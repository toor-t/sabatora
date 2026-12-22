import * as React from 'react';
import * as renderer from 'react-test-renderer';
import CreateFormDataGridComponent from '../../src/components/CreateFormDataGridComponent';

jest.mock('electron', () => ({ ipcRenderer: { once: jest.fn(), send: jest.fn() } }));
jest.mock('react-data-grid', () => {
    const React = require('react');
    const Grid = (props: any) => <div>{props.toolbar}</div>;
    Grid.editors = { EditorBase: React.Component };
    return Grid;
});
jest.mock('react-data-grid-addons', () => ({
    Toolbar: (props: any) => <div>{props.children}</div>,
    Editors: { AutoComplete: () => null, SimpleTextEditor: () => null }
}));

describe('CreateFormDataGridComponent', () => {
    it('calls addRow when the add row button is clicked', () => {
        const addRow = jest.fn();
        const tree = renderer.create(
            <CreateFormDataGridComponent
                rows={[]}
                autoCompleteOptions={{}}
                selectedRowsCount={0}
                firstSelectedRowIdx={0}
                onGridRowUpdate={jest.fn()}
                onSelectedCell={jest.fn()}
                updateAutoCompleteOptions={jest.fn()}
                addRow={addRow}
                deleteRows={jest.fn()}
                selectRows={jest.fn()}
                deselectRows={jest.fn()}
                addSubtotalRow={jest.fn()}
            />
        );
        const buttons = tree.root.findAllByType('button');
        buttons[0].props.onClick({});
        expect(addRow).toHaveBeenCalledTimes(1);
        expect(buttons[2].props.disabled).toBe(true);
    });
});
