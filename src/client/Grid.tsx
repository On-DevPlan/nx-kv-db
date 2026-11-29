// AG Grid（Community）薄包装：统一主题类、行选择与尺寸约束。
// 样式在插件入口引入；这里只负责组件。
import { AgGridReact } from 'ag-grid-react';
import type {
  CellValueChangedEvent,
  ColDef,
  GridApi,
  GridReadyEvent,
  RowSelectionOptions,
} from 'ag-grid-community';
import 'ag-grid-community/styles/ag-grid.css';
import 'ag-grid-community/styles/ag-theme-quartz.css';

export interface DbGridProps {
  rowData: Record<string, unknown>[];
  columnDefs: ColDef<Record<string, unknown>>[];
  /** 允许勾选行（删除用）。 */
  selectable?: boolean;
  onCellValueChanged?: (event: CellValueChangedEvent<Record<string, unknown>>) => void;
  onReady?: (api: GridApi<Record<string, unknown>>) => void;
  getRowId?: (row: Record<string, unknown>) => string;
}

const SELECTION: RowSelectionOptions<Record<string, unknown>> = {
  mode: 'multiRow',
  checkboxes: true,
  headerCheckbox: true,
  // 点单元格进入编辑/聚焦，不误触整行选中；勾选走复选框。
  enableClickSelection: false,
};

export function DbGrid({ rowData, columnDefs, selectable, onCellValueChanged, onReady, getRowId }: DbGridProps) {
  return (
    <div className="ag-theme-quartz kvdb-grid">
      <AgGridReact<Record<string, unknown>>
        rowData={rowData}
        columnDefs={columnDefs}
        defaultColDef={{ resizable: true, sortable: true, filter: true, minWidth: 80 }}
        animateRows
        rowSelection={selectable ? SELECTION : undefined}
        getRowId={getRowId ? (params) => getRowId(params.data) : undefined}
        onGridReady={(event: GridReadyEvent<Record<string, unknown>>) => onReady?.(event.api)}
        onCellValueChanged={(event) => onCellValueChanged?.(event)}
      />
    </div>
  );
}
