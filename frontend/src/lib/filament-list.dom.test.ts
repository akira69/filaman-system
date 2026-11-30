// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { transpileModule } from 'typescript'
import { afterEach, expect, it, vi } from 'vitest'
import { astroPageFunction } from '../../tests/helpers/astro-script'
import { escapeHtml, formatNumericRange, getExtraFieldColumnValue, renderExtraFieldColumn } from './extra-fields'
import { toColorSwatchBackground } from './colors'
import { formatPrice } from './format'
import { columnClassName } from './column-key'
import { fdbContribCell, fdbLinkCell, isFdbLinked, protectionOf, rowSendMode, sendButtonLabel } from './filamentdb-contrib'
import { tableAction } from './table-actions'

const source = readFileSync('src/pages/filaments/index.astro', 'utf8')
const script = source.slice(source.indexOf('    function renderColorDots'), source.indexOf('    function setupHeaderFilters'))
const render = new Function('escapeHtml', 'formatNumericRange', 'toColorSwatchBackground', 'formatPrice', 'getExtraFieldColumnValue', 'renderExtraFieldColumn', 'columnClassName', 'fdbLinkCell', 'fdbContribCell', 'protectionOf', 'isFdbLinked', 'rowSendMode', 'sendButtonLabel', 'tableAction', `
  const selectedFilamentIds = new Set(), filamentContribEntries = new Map(), filamentLinkIssues = new Map(), getCurrency = () => 'EUR', t = () => '';
  const compactPicker = false, selectForSpool = false, createFilamentHref = '/filaments/new', updateBulkBar = () => {};
  const showRowActions = true, filamentColumnCount = 36, canEditFilament = false, canDeleteFilament = false, filamentContribReady = true;
  let fdbCanContribute = false;
  const filamentExtraFields = [{ key: 'notes', label: 'Notes', field_type: 'text' }];
  const filReorder = { applyOrder() {} }, filResize = { refreshColumns() {} };
  ${transpileModule(script, {}).outputText}
  const setCanContribute = value => { fdbCanContribute = value };
  return { renderFilaments, renderGroupedFilaments, filamentContribEntries, setCanContribute };
`)(escapeHtml, formatNumericRange, toColorSwatchBackground, formatPrice, getExtraFieldColumnValue, renderExtraFieldColumn, columnClassName, fdbLinkCell, fdbContribCell, protectionOf, isFdbLinked, rowSendMode, sendButtonLabel, tableAction)

afterEach(() => {
  document.body.innerHTML = ''
  render.filamentContribEntries.clear()
  render.setCanContribute(false)
})

it.each(['renderFilaments', 'renderGroupedFilaments'])('%s renders stored text without interpreting markup', mode => {
  document.body.innerHTML = '<table><tbody id="filaments-table"></tbody></table>'
  const text = '<img src=x onerror=alert(1)> &lt;svg&gt; A&B "grade"'
  const attribute = '" onload="alert(1)'
  render[mode]([{
    id: 1, manufacturer_id: 1, manufacturer: { name: text, logo_url: attribute },
    designation: text, material_type: 'PLA', diameter_mm: 1.75,
    manufacturer_sku: text, ams_compatibility: [text, 'AMS'],
    build_plate_compatibility: [text], spool_material: text, custom_fields: { notes: text },
    colors: [{ color: { name: attribute, hex_code: '#FF0000' } }],
  }])
  for (const column of ['sku', 'build_plates', 'spool_material', 'manufacturer', 'designation', 'cf_notes']) {
    expect(document.querySelector(`.col-${column}`)?.textContent?.trim()).toBe(text)
  }
  expect(document.querySelector('.col-ams')?.textContent).toBe(`${text}, AMS`)
  expect(document.querySelectorAll('img')).toHaveLength(1)
  expect(document.querySelector('img')?.getAttribute('src')).toBe(attribute)
  expect(document.querySelectorAll('[onload], svg, script')).toHaveLength(0)
  expect(document.querySelector('.col-colors span')?.getAttribute('title')).toBe(attribute)
  const group = document.querySelector<HTMLElement>('tr[data-group]')
  group?.click()
  group?.click()
  expect(document.querySelectorAll('img')).toHaveLength(1)
  if (group) expect(group.textContent).toContain(text)
})

it('preserves missing-value fallbacks and normal text', () => {
  document.body.innerHTML = '<table><tbody id="filaments-table"></tbody></table>'
  render.renderFilaments([{ id: 1, designation: 'PLA <silk>', material_type: 'PLA', diameter_mm: 1.75,
    ams_compatibility: [], build_plate_compatibility: null, colors: [] }])
  expect(document.querySelector('.col-designation')?.textContent?.trim()).toBe('PLA <silk>')
  for (const column of ['sku', 'ams', 'build_plates', 'spool_material', 'cf_notes']) {
    expect(document.querySelector(`.col-${column}`)?.textContent).toBe('-')
  }
})

it('shows the contribution status in its own column, not next to the designation', () => {
  document.body.innerHTML = '<table><tbody id="filaments-table"></tbody></table>'
  render.filamentContribEntries.set(1, { status: 'pending' })
  render.renderFilaments([
    { id: 1, designation: 'PLA A', material_type: 'PLA', diameter_mm: 1.75, colors: [] },
    { id: 2, designation: 'PLA B', material_type: 'PLA', diameter_mm: 1.75, colors: [] },
  ])
  const rows = document.querySelectorAll('tr[data-filament-row]')
  expect(rows[0].querySelector('.col-designation .fdb-status')).toBeNull()
  expect(rows[0].querySelector('.col-fdb_contrib [data-fdb-status]')?.getAttribute('data-fdb-status')).toBe('pending')
  expect(rows[1].querySelector('.col-fdb_contrib [data-fdb-submitted="false"]')).not.toBeNull()
})

it('offers a row update only when a linked filament has a known change', () => {
  document.body.innerHTML = '<table><tbody id="filaments-table"></tbody></table>'
  render.setCanContribute(true)
  render.filamentContribEntries.set(2, { status: 'linked', changed: true })
  const filament = { designation: 'PLA', material_type: 'PLA', colors: [] }
  render.renderFilaments([
    { ...filament, id: 1, custom_fields: { filamentdb_id: 101 } },
    { ...filament, id: 2, custom_fields: { filamentdb_id: 102 } },
    { ...filament, id: 3 },
  ])
  expect(document.querySelector('[data-filament-row="1"] .btn-fdb-send')).toBeNull()
  expect(document.querySelector('[data-filament-row="2"] .btn-fdb-send')?.getAttribute('aria-label')).toBe(sendButtonLabel('update'))
  expect(document.querySelector('[data-filament-row="3"] .btn-fdb-send')?.getAttribute('aria-label')).toBe(sendButtonLabel('send'))
})

it.each([[0, 1], [1, 2], [2, 2]])('reports the API deletion count %i for %i requested filaments', async (deleted, requested) => {
  const ids = Array.from({ length: requested }, (_, index) => index + 1)
  const fetch = vi.fn(async () => ({ ok: true, json: async () => ({ success: true, count: deleted }) }))
  const alert = vi.fn()
  const success = vi.fn()
  const run = new Function('fetch', 'dialogWindow', 't', `
    const getCsrfToken = () => '', getAbortSignal = () => undefined, panelSignal = { aborted: false };
    const updateBulkBar = () => {}, loadFilaments = () => {};
    const selectedFilamentIds = new Set(), selectedPickerFilaments = new Map();
    ${astroPageFunction('filaments/index', 'deleteFilaments')}
    return deleteFilaments;
  `)(fetch, { __fmConfirm: async () => ({ confirmed: true, checked: false }), __fmAlert: alert, __fmSuccess: success },
    (key: string, values: Record<string, number> = {}) => [key, values.count, values.skipped])
  await run(ids)

  expect(fetch).toHaveBeenCalledWith('/api/v1/filaments/bulk', expect.objectContaining({
    method: 'DELETE', body: JSON.stringify({ filament_ids: ids, force: false }),
  }))
  if (deleted === requested) {
    expect(success).toHaveBeenCalledWith(['filaments.bulkDeleteSuccess', deleted, undefined])
    expect(alert).not.toHaveBeenCalled()
  } else {
    expect(alert).toHaveBeenCalledWith(['filaments.bulkDeleteIncomplete', deleted, requested - deleted])
    expect(success).not.toHaveBeenCalled()
  }
})
