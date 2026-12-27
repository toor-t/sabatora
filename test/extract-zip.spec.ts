import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// `yauzl` is a dependency of `extract-zip`; the `require` below loads the
// patched package straight from node_modules.
const extract = require('extract-zip');

interface ZipEntrySpec {
    fileName: string;
    data: string;
    /** Unix mode, e.g. 0o100644 (regular file) or 0o120777 (symlink). */
    mode: number;
}

// `Buffer.concat` / `writeFileSync` hit `Uint8Array<ArrayBufferLike>`
// generics that the pinned @types/node (12) cannot satisfy under TS 5.9,
// so concatenate by hand.
function concatBuffers(parts: Buffer[]): Buffer {
    const total = parts.reduce((sum, part) => sum + part.length, 0);
    const out = Buffer.alloc(total);
    let offset = 0;
    for (const part of parts) {
        out.set(part, offset);
        offset += part.length;
    }
    return out;
}

async function createZip(zipPath: string, entries: ZipEntrySpec[]): Promise<void> {
    // Write a minimal zip archive by hand: extract-zip only needs the
    // entries' names, external attributes, and payloads.
    const localParts: Buffer[] = [];
    const centralParts: Buffer[] = [];
    let offset = 0;

    const crc32 = (buf: Buffer): number => {
        let crc = 0xffffffff;
        for (let i = 0; i < buf.length; i++) {
            crc ^= buf[i];
            for (let j = 0; j < 8; j++) {
                crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
            }
        }
        return (crc ^ 0xffffffff) >>> 0;
    };

    for (const entry of entries) {
        const name = Buffer.from(entry.fileName, 'utf8');
        const data = Buffer.from(entry.data, 'utf8');
        const crc = crc32(data);

        const localHeader = Buffer.alloc(30);
        localHeader.writeUInt32LE(0x04034b50, 0);
        localHeader.writeUInt16LE(20, 4); // version needed
        localHeader.writeUInt16LE(0x0800, 6); // UTF-8 flag
        localHeader.writeUInt16LE(0, 8); // store (no compression)
        localHeader.writeUInt32LE(crc, 14);
        localHeader.writeUInt32LE(data.length, 18);
        localHeader.writeUInt32LE(data.length, 22);
        localHeader.writeUInt16LE(name.length, 26);
        localHeader.writeUInt16LE(0, 28); // extra length
        localParts.push(localHeader, name, data);

        const centralHeader = Buffer.alloc(46);
        centralHeader.writeUInt32LE(0x02014b50, 0);
        centralHeader.writeUInt16LE(20, 4); // version made by
        centralHeader.writeUInt16LE(20, 6); // version needed
        centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 flag
        centralHeader.writeUInt16LE(0, 10); // store
        centralHeader.writeUInt32LE(crc, 16);
        centralHeader.writeUInt32LE(data.length, 20);
        centralHeader.writeUInt32LE(data.length, 24);
        centralHeader.writeUInt16LE(name.length, 28);
        // externalFileAttributes @32, comment/extra @30/@32, disk @34,
        // internal attrs @36, external attrs @38, local header offset @42
        centralHeader.writeUInt32LE(((entry.mode & 0xffff) << 16) >>> 0, 38);
        centralHeader.writeUInt32LE(offset, 42);
        centralParts.push(centralHeader, name);

        offset += localHeader.length + name.length + data.length;
    }

    const centralDirectory = concatBuffers(centralParts);
    const endRecord = Buffer.alloc(22);
    endRecord.writeUInt32LE(0x06054b50, 0);
    endRecord.writeUInt16LE(entries.length, 8); // entries on this disk
    endRecord.writeUInt16LE(entries.length, 10); // total entries
    endRecord.writeUInt32LE(centralDirectory.length, 12);
    endRecord.writeUInt32LE(offset, 16); // central directory offset

    fs.writeFileSync(zipPath, concatBuffers([...localParts, centralDirectory, endRecord]));
}

function makeTempDir(): string {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'extract-zip-'));
}

const FILE = 0o100644;
const DIR = 0o040755;
const SYMLINK = 0o120777;

describe('patched extract-zip', () => {
    let workDir: string;

    beforeEach(() => {
        workDir = makeTempDir();
    });

    afterEach(() => {
        // `fs.rmSync` / `rmdirSync(path, { recursive })` are not in the
        // pinned @types/node, so clean up recursively by hand.
        const remove = (target: string): void => {
            for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
                const child = path.join(target, entry.name);
                if (entry.isDirectory() && !entry.isSymbolicLink()) {
                    remove(child);
                } else {
                    fs.unlinkSync(child);
                }
            }
            fs.rmdirSync(target);
        };
        remove(workDir);
    });

    it('extracts regular files and in-bounds symlinks', async () => {
        const zipPath = path.join(workDir, 'ok.zip');
        await createZip(zipPath, [
            { fileName: 'hello.txt', data: 'hello', mode: FILE },
            { fileName: 'sub/nested.txt', data: 'nested', mode: FILE },
            { fileName: 'link', data: 'hello.txt', mode: SYMLINK }
        ]);

        const dest = path.join(workDir, 'out');
        await extract(zipPath, { dir: dest });

        expect(fs.readFileSync(path.join(dest, 'hello.txt'), 'utf8')).toBe('hello');
        expect(fs.readFileSync(path.join(dest, 'sub/nested.txt'), 'utf8')).toBe('nested');
        expect(fs.readlinkSync(path.join(dest, 'link'))).toBe('hello.txt');
    });

    it('rejects symlinks whose target escapes the destination', async () => {
        const zipPath = path.join(workDir, 'evil.zip');
        await createZip(zipPath, [{ fileName: 'link', data: '../../../../etc/passwd', mode: SYMLINK }]);

        await expect(extract(zipPath, { dir: path.join(workDir, 'out') })).rejects.toThrow(
            /Out of bound symlink target/
        );
    });

    it('rejects chained symlinks that resolve outside the destination', async () => {
        // `dir/root -> ..` is in-bounds on its own, but `escape -> dir/root/../outside`
        // only resolves to `outside` (beside the destination) once the planted
        // symlink is followed. A purely lexical `path.resolve` check misses this.
        const zipPath = path.join(workDir, 'chained.zip');
        await createZip(zipPath, [
            { fileName: 'dir/root', data: '..', mode: SYMLINK },
            { fileName: 'escape', data: 'dir/root/../outside', mode: SYMLINK }
        ]);

        const dest = path.join(workDir, 'out');
        await expect(extract(zipPath, { dir: dest })).rejects.toThrow(/Out of bound symlink target/);
        expect(fs.existsSync(path.join(workDir, 'outside'))).toBe(false);
    });

    it('allows chained symlinks that stay inside the destination', async () => {
        const zipPath = path.join(workDir, 'chained-ok.zip');
        await createZip(zipPath, [
            { fileName: 'inner', data: '.', mode: SYMLINK },
            { fileName: 'ok', data: 'inner/file', mode: SYMLINK },
            { fileName: 'file', data: 'content', mode: FILE }
        ]);

        const dest = path.join(workDir, 'out');
        await extract(zipPath, { dir: dest });

        expect(fs.readlinkSync(path.join(dest, 'ok'))).toBe('inner/file');
        expect(fs.readFileSync(path.join(dest, 'file'), 'utf8')).toBe('content');
    });

    it('rejects writes through a symlink planted by an earlier entry', async () => {
        const zipPath = path.join(workDir, 'write-through.zip');
        await createZip(zipPath, [
            { fileName: 'planted', data: '../outside.txt', mode: SYMLINK },
            { fileName: 'planted', data: 'PWNED', mode: FILE }
        ]);

        await expect(extract(zipPath, { dir: path.join(workDir, 'out') })).rejects.toThrow(
            /Out of bound symlink target/
        );
        expect(fs.existsSync(path.join(workDir, 'outside.txt'))).toBe(false);
    });

    it('rejects a symlink created under a symlinked parent directory', async () => {
        // `alias -> .` resolves inside the destination, but the filesystem
        // follows `alias` before `..` is applied, so `alias/escape ->
        // ../outside` points beside the destination. The parent must be
        // canonicalized before the target is walked.
        const zipPath = path.join(workDir, 'alias.zip');
        await createZip(zipPath, [
            { fileName: 'alias', data: '.', mode: SYMLINK },
            { fileName: 'alias/escape', data: '../outside', mode: SYMLINK }
        ]);

        const dest = path.join(workDir, 'out');
        await expect(extract(zipPath, { dir: dest })).rejects.toThrow(/Out of bound symlink target/);
        expect(fs.existsSync(path.join(workDir, 'outside'))).toBe(false);
    });

    it('revalidates symlinks after later entries plant a symlink in their path', async () => {
        // `escape` is created while `dir/root` is still missing, so the
        // initial check folds it lexically and accepts it. The later
        // `dir/root -> ..` entry then makes the completed `escape`
        // resolve beside the destination.
        const zipPath = path.join(workDir, 'deferred.zip');
        await createZip(zipPath, [
            { fileName: 'dir/', data: '', mode: DIR },
            { fileName: 'escape', data: 'dir/root/../outside', mode: SYMLINK },
            { fileName: 'dir/root', data: '..', mode: SYMLINK }
        ]);

        const dest = path.join(workDir, 'out');
        await expect(extract(zipPath, { dir: dest })).rejects.toThrow(/Out of bound symlink target/);
        expect(fs.existsSync(path.join(workDir, 'outside'))).toBe(false);
    });

    it('allows an in-bounds dangling target containing ..', async () => {
        // `future` does not exist when `forward` is created; the missing
        // component must be kept in the lexical remainder so that
        // `future/../file` is evaluated as `file` inside the destination.
        const zipPath = path.join(workDir, 'forward.zip');
        await createZip(zipPath, [
            { fileName: 'forward', data: 'future/../file', mode: SYMLINK },
            { fileName: 'future/', data: '', mode: DIR },
            { fileName: 'file', data: 'content', mode: FILE }
        ]);

        const dest = path.join(workDir, 'out');
        await extract(zipPath, { dir: dest });

        expect(fs.readlinkSync(path.join(dest, 'forward'))).toBe('future/../file');
        expect(fs.readFileSync(path.join(dest, 'file'), 'utf8')).toBe('content');
    });
});
