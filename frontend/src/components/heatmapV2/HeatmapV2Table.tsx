import { useMemo } from 'react';
import { Button, Form } from 'react-bootstrap';
import { Download } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import SearchableDataTable, { type SearchableColumn } from '../ui/kit/SearchableDataTable';
import { csvOf, residual, type Display, type Row } from './heatmapV2Model';

type TableRow = Row & { estimate: number | null };

type HeatmapV2TableProps = {
  rows: Row[];
  /** The model at each point - null: excluded, no model. */
  estimates: Map<number, number>;
  display: Display;
  drawing: 'surface' | 'circles';
  selected: ReadonlySet<number>;
  onSelect: (nr: number) => void;
  onExclude: (nr: number, exclude: boolean) => void;
  canExclude: boolean;
  valueLabel: string;
  unit: string;
  qualityUnit: string;
  /** File name parts: heatmap_<project>_<mode>[_<wp mode>]_<end>. */
  fileName: string;
};

const fmt = (value: number | null | undefined, digits = 2) =>
  value == null || !Number.isFinite(value) ? '—' : value.toFixed(digits);

/** Q and B as percent, the potential as is. */
const shown = (display: Display, value: number | null) =>
  value == null ? null : display === 'quality' || display === 'calm' ? value * 100 : value;

/**
 * The measure points of the map: every valid one at or above the threshold
 * and every excluded one (grey, can be taken in again) - selected first,
 * then by the map value. "Auswahl" picks the sensor for the time series,
 * "Ausschließen" takes it out of the surface for everyone at the location.
 * The CSV holds exactly the rows shown, in their order.
 */
const HeatmapV2Table = ({
  rows,
  estimates,
  display,
  drawing,
  selected,
  onSelect,
  onExclude,
  canExclude,
  valueLabel,
  unit,
  qualityUnit,
  fileName,
}: HeatmapV2TableProps) => {
  const { t } = useTranslation();
  const quality = display === 'quality' || display === 'calm';
  const data: TableRow[] = useMemo(
    () => rows.map((row) => ({ ...row, estimate: row.excluded ? null : (estimates.get(row.nr) ?? null) })),
    [rows, estimates],
  );

  const columns: SearchableColumn<TableRow>[] = useMemo(() => {
    const list: SearchableColumn<TableRow>[] = [
      {
        id: 'select',
        name: t('heatmap_v2_col_select'),
        width: '70px',
        cell: (row) => (
          <Form.Check
            aria-label={t('heatmap_v2_col_select')}
            checked={selected.has(row.nr)}
            onChange={() => onSelect(row.nr)}
          />
        ),
      },
      {
        id: 'exclude',
        name: t('heatmap_v2_col_exclude'),
        width: '90px',
        cell: (row) => (
          <Form.Check
            aria-label={t('heatmap_v2_col_exclude')}
            checked={row.excluded}
            disabled={!canExclude}
            onChange={() => onExclude(row.nr, !row.excluded)}
          />
        ),
      },
      {
        id: 'nr',
        name: t('heatmap_v2_col_point'),
        sortable: true,
        selector: (row) => row.nr,
        searchText: (row) => `${row.nr} ${row.name ?? ''}`,
        cell: (row) => <strong>{row.name ? `${row.nr} · ${row.name}` : row.nr}</strong>,
        width: '120px',
      },
      { id: 'x', name: 'x [m]', sortable: true, selector: (row) => row.x_m, cell: (row) => fmt(row.x_m), width: '90px' },
      { id: 'y', name: 'y [m]', sortable: true, selector: (row) => row.y_m, cell: (row) => fmt(row.y_m), width: '90px' },
      {
        id: 'value',
        name: `${valueLabel} [${unit}]`,
        sortable: true,
        selector: (row) => row.value ?? -Infinity,
        cell: (row) => <strong>{fmt(row.value, 3)}</strong>,
        width: '140px',
      },
      {
        id: 'sigma',
        name: `σ [${qualityUnit}]`,
        sortable: true,
        selector: (row) => row.quality?.sigma ?? -Infinity,
        cell: (row) => fmt(row.quality?.sigma),
        width: '90px',
      },
      {
        id: 'sigma_ref',
        name: `σ Ref. [${qualityUnit}]`,
        sortable: true,
        selector: (row) => row.quality?.reference_sigma ?? -Infinity,
        cell: (row) => fmt(row.quality?.reference_sigma),
        width: '110px',
      },
    ];
    if (drawing === 'circles') {
      list.push({
        id: 'map',
        name: t('heatmap_v2_col_map_value'),
        sortable: true,
        selector: (row) => row.metric ?? -Infinity,
        cell: (row) => fmt(shown(display, row.metric)),
        width: '120px',
      });
      return list;
    }
    list.push(
      {
        id: 'input',
        name: t('heatmap_v2_col_input') + (quality ? ' [%]' : ''),
        sortable: true,
        selector: (row) => row.metric ?? -Infinity,
        cell: (row) => fmt(shown(display, row.metric)),
        width: '100px',
      },
      {
        id: 'estimate',
        name: t('heatmap_v2_col_estimate') + (quality ? ' [%]' : ''),
        sortable: true,
        selector: (row) => row.estimate ?? -Infinity,
        cell: (row) => fmt(shown(display, row.estimate)),
        width: '110px',
      },
      {
        id: 'delta',
        name: t('heatmap_v2_col_delta') + (quality ? ' [pp]' : ''),
        sortable: true,
        selector: (row) => (row.estimate != null && row.metric != null ? residual(row.estimate, row.metric) : -Infinity),
        cell: (row) =>
          fmt(row.estimate != null && row.metric != null ? shown(display, residual(row.estimate, row.metric)) : null),
        width: '100px',
      },
    );
    return list;
  }, [t, selected, onSelect, onExclude, canExclude, valueLabel, unit, qualityUnit, drawing, display, quality]);

  const download = () => {
    const header = columns.map((column) => String(column.name));
    const yes = t('heatmap_v2_yes');
    const no = t('heatmap_v2_no');
    const lines = data.map((row) => {
      const base: (string | number | null)[] = [
        selected.has(row.nr) ? yes : no,
        row.excluded ? yes : no,
        row.name ? `${row.nr} · ${row.name}` : String(row.nr),
        row.x_m,
        row.y_m,
        row.value,
        row.quality?.sigma ?? null,
        row.quality?.reference_sigma ?? null,
      ];
      if (drawing === 'circles') return [...base, shown(display, row.metric)];
      const delta = row.estimate != null && row.metric != null ? residual(row.estimate, row.metric) : null;
      return [...base, shown(display, row.metric), shown(display, row.estimate), shown(display, delta)];
    });
    const blob = new Blob([csvOf(header, lines)], { type: 'text/csv;charset=utf-8' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `${fileName}.csv`;
    link.click();
    URL.revokeObjectURL(link.href);
  };

  return (
    <SearchableDataTable
      columns={columns}
      data={data}
      keyField="nr"
      dense
      highlightOnHover
      conditionalRowStyles={[{ when: (row: TableRow) => row.excluded, classNames: ['heatmap-v2-row--excluded'] }]}
      toolbar={
        <Button size="sm" variant="outline-secondary" onClick={download} data-testid="heatmap-v2-csv">
          <Download aria-hidden /> {t('heatmap_v2_csv')}
        </Button>
      }
      labels={{
        placeholder: t('heatmap_v2_search'),
        count: (count, total) => t('devices_search_count', { count, total }),
      }}
      mobileColumns={['select', 'nr', 'value']}
      testId="heatmap-v2-table"
    />
  );
};

export default HeatmapV2Table;
