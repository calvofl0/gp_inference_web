// Tabulator Grid Management for Batch Predictions

import { predictMean, confidenceHalfWidth } from './inference.js';
import { parseClipboard } from './clipboard.js';

let gridInstance = null;
let currentModel = null;

/**
 * Initialize Tabulator grid with predictor columns and result column
 * @param {Object} model - GP model object
 * @param {HTMLElement} container - Container element for the grid
 * @returns {Object} Tabulator instance
 */
export function initializeGrid(model, container) {
  currentModel = model;

  // Build column definitions
  const columns = [];

  // Add predictor columns (editable)
  if (model.predictor_names) {
    model.predictor_names.forEach((name, idx) => {
      const description = model.predictor_descriptions?.[idx] || '';
      columns.push({
        title: name,
        field: name,
        editor: 'number',
        editorParams: {
          min: -Infinity,
          max: Infinity,
          step: 'any'
        },
        headerTooltip: description || `Enter ${name} value`,
        validator: ['required', 'numeric'],
        headerSort: false,
        minWidth: 100,
        widthGrow: 1,
        cssClass: 'predictor-column'
      });
    });
  }

  // Add prediction result column
  const responseName = model.response_name || 'Prediction';
  columns.push({
    title: `📊 ${responseName}`,
    field: '_mean',
    editor: false,
    headerSort: false,
    minWidth: 150,
    widthGrow: 2,
    cssClass: 'result-column',
    headerCssClass: 'result-column',
    titleFormatter: function(cell) {
      const title = cell.getValue();
      return `${title} <i class="bi bi-clipboard copy-column-icon" data-field="_mean" title="Copy this column"></i>`;
    },
    formatter: function(cell) {
      const value = cell.getValue();
      if (value === undefined || value === null) return '<em class="text-muted">—</em>';
      if (typeof value === 'object' && value.error) return `<span class="error-cell">${value.error}</span>`;
      return typeof value === 'number' ? value.toFixed(1) : value;
    }
  });

  // Add confidence interval column
  columns.push({
    title: '<i class="bi bi-arrows-expand"></i> Confidence Interval',
    field: '_ci',
    editor: false,
    headerSort: false,
    minWidth: 180,
    widthGrow: 1.5,
    headerTooltip: 'Confidence interval for the prediction (e.g., ± 12.3 for 95% coverage)',
    cssClass: 'result-column',
    headerCssClass: 'result-column',
    titleFormatter: function(cell) {
      const title = cell.getValue();
      return `${title} <i class="bi bi-clipboard copy-column-icon" data-field="_ci" title="Copy this column"></i>`;
    },
    formatter: function(cell) {
      const value = cell.getValue();
      if (value === undefined || value === null) return '<em class="text-muted">—</em>';
      return value;
    }
  });

  // Initialize Tabulator
  gridInstance = new Tabulator(container, {
    data: [{}], // Start with one empty row
    columns: columns,
    layout: 'fitData', // Allow horizontal scrolling
    maxHeight: '600px', // Auto-size to content with max height
    clipboard: false, // Disable built-in clipboard to use custom handler
    selectableRows: true,
    index: '_id',
    keybindings: {
      navPrev: 'shift + tab',
      navNext: 'tab',
      navUp: 'up',
      navDown: 'down',
      navLeft: 'left',
      navRight: 'right',
    },
    // Accessibility
    tabEndNewRow: true,
    headerVisible: true,
    // Row formatter for incomplete rows
    rowFormatter: function(row) {
      const data = row.getData();
      const hasAllPredictors = currentModel.predictor_names.every(name => {
        const val = data[name];
        return val !== undefined && val !== null && val !== '';
      });
      if (!hasAllPredictors && !data._result) {
        row.getElement().classList.add('incomplete-row');
      } else {
        row.getElement().classList.remove('incomplete-row');
      }
    }
  });

  // Add custom paste event handler
  let lastSelectedCell = null;

  // Track cell selection
  gridInstance.on('cellClick', function(e, cell) {
    lastSelectedCell = { row: cell.getRow(), column: cell.getColumn() };
  });

  container.addEventListener('paste', (e) => {
    e.preventDefault();
    const clipboard = e.clipboardData.getData('text');
    console.log('[DEBUG] Paste event triggered, clipboard:', clipboard);
    console.log('[DEBUG] Last selected cell:', lastSelectedCell);

    handlePaste(clipboard, lastSelectedCell);
  });

  // Add click handlers for column copy icons
  container.addEventListener('click', (e) => {
    if (e.target.classList.contains('copy-column-icon')) {
      const field = e.target.dataset.field;
      copyColumnToClipboard(field);
    }
  });

  return gridInstance;
}

/**
 * Handle paste event and update grid
 */
function handlePaste(clipboard, selectedCell) {
  console.log('[DEBUG] handlePaste called');

  const lines = clipboard.trim().split(/\r?\n/);

  // Mode 1: Single value - let Tabulator's default cell editing handle it
  if (lines.length === 1 && !lines[0].includes('\t') && !lines[0].includes(',')) {
    console.log('[DEBUG] Single value paste - skipping custom handler');
    return;
  }

  const delimiter = clipboard.includes('\t') ? '\t' : ',';

  // Check if first row has non-numeric values (headers)
  const firstRow = lines[0].split(delimiter).map(h => h.trim());
  const hasNonNumeric = firstRow.some(cell => {
    if (!cell) return false;
    return isNaN(parseFloat(cell));
  });

  if (hasNonNumeric && lines.length >= 2) {
    // Mode 3: Header-based paste - replace all data
    const result = customPasteParser(clipboard);
    console.log('[DEBUG] Header-based paste result:', result);

    if (result && Array.isArray(result) && result.length > 0) {
      gridInstance.clearData();
      gridInstance.setData(result);

      // Auto-predict if rows are complete
      checkAndAutoPredict();
    }
  } else {
    // Mode 2: Range paste - paste from selected cell (Excel-like)
    console.log('[DEBUG] Range paste from selected cell');
    pasteRangeFromCell(clipboard, delimiter, selectedCell);

    // Auto-predict if rows are complete
    checkAndAutoPredict();
  }
}

/**
 * Check if any rows are complete and trigger auto-predict
 */
function checkAndAutoPredict() {
  // Wait a brief moment for Tabulator to finish updating
  setTimeout(() => {
    const rows = gridInstance.getRows();
    let hasCompleteRows = false;

    for (const row of rows) {
      const rowData = row.getData();
      const isComplete = currentModel.predictor_names.every(name => {
        const val = rowData[name];
        return val !== undefined && val !== null && val !== '' && !isNaN(parseFloat(val));
      });

      if (isComplete) {
        hasCompleteRows = true;
        break;
      }
    }

    if (hasCompleteRows) {
      console.log('[DEBUG] Auto-triggering prediction after paste');
      // Get coverage from the input field
      const coverageInput = document.getElementById('coverage');
      const coveragePercent = coverageInput ? parseFloat(coverageInput.value) || 95 : 95;
      predictAllRows(coveragePercent);
    }
  }, 100);
}

/**
 * Paste range data starting from selected cell (Excel-like behavior)
 */
function pasteRangeFromCell(clipboard, delimiter, selectedCell) {
  const lines = clipboard.trim().split(/\r?\n/);
  const allColumns = currentModel.predictor_names.concat(['_mean', '_ci']);

  // Find starting position
  let startRow = 0;
  let startCol = 0;

  if (selectedCell) {
    const rows = gridInstance.getRows();
    startRow = rows.findIndex(r => r === selectedCell.row);
    startCol = allColumns.indexOf(selectedCell.column.getField());

    if (startRow === -1) startRow = 0;
    if (startCol === -1) startCol = 0;
  }

  console.log('[DEBUG] Paste starting at row', startRow, 'col', startCol);

  // Parse paste data
  const pasteData = lines.map(line =>
    line.split(delimiter).map(v => v.trim())
  );

  // Get or create rows
  const rows = gridInstance.getRows();
  const rowsNeeded = startRow + pasteData.length;

  // Add rows if needed
  for (let i = rows.length; i < rowsNeeded; i++) {
    gridInstance.addRow({});
  }

  // Update cells
  const updatedRows = gridInstance.getRows();
  pasteData.forEach((rowValues, rowOffset) => {
    const rowIdx = startRow + rowOffset;
    if (rowIdx < updatedRows.length) {
      const row = updatedRows[rowIdx];
      const updateObj = {};

      rowValues.forEach((value, colOffset) => {
        const colIdx = startCol + colOffset;
        if (colIdx < allColumns.length) {
          const field = allColumns[colIdx];
          // Don't paste into result columns
          if (field !== '_mean' && field !== '_ci') {
            const numValue = parseFloat(value);
            updateObj[field] = isNaN(numValue) ? value : numValue;
          }
        }
      });

      if (Object.keys(updateObj).length > 0) {
        row.update(updateObj);
      }
    }
  });
}

/**
 * Custom paste parser for Excel-like behavior
 * Handles three modes:
 * 1. Single value
 * 2. Multi-value range (no headers)
 * 3. Header-based matching
 */
function customPasteParser(clipboard) {
  console.log('[DEBUG] Paste detected:', clipboard);

  const lines = clipboard.trim().split(/\r?\n/);

  // Mode 1: Single value
  if (lines.length === 1 && !lines[0].includes('\t') && !lines[0].includes(',')) {
    return clipboard; // Let Tabulator handle single cell paste
  }

  // Detect delimiter
  const delimiter = clipboard.includes('\t') ? '\t' : ',';

  // Mode 3: Header-based matching (if first row contains non-numeric values)
  if (lines.length >= 2) {
    const firstRow = lines[0].split(delimiter).map(h => h.trim());

    // Check if first row has at least one non-numeric cell
    const hasNonNumeric = firstRow.some(cell => {
      // Empty cells are considered numeric (missing data)
      if (!cell) return false;
      // Check if it's a number
      const num = parseFloat(cell);
      return isNaN(num);
    });

    if (hasNonNumeric) {
      return parseHeaderBasedPaste(clipboard);
    }
  }

  // Mode 2: Multi-value range paste (no headers)
  return parseRangePaste(clipboard, delimiter);
}

/**
 * Parse header-based paste using existing smart matching
 */
function parseHeaderBasedPaste(clipboard) {
  const lines = clipboard.trim().split(/\r?\n/);
  const delimiter = clipboard.includes('\t') ? '\t' : ',';
  const headers = lines[0].split(delimiter).map(h => h.trim());

  console.log('[DEBUG] parseHeaderBasedPaste - headers:', headers);
  console.log('[DEBUG] parseHeaderBasedPaste - predictor_names:', currentModel.predictor_names);

  // Build column mapping using parseClipboard's smart matching
  const result = parseClipboard(clipboard, currentModel.predictor_names);
  console.log('[DEBUG] parseHeaderBasedPaste - parseClipboard result:', result);

  // Convert to Tabulator format: array of row objects
  const rows = [];

  // Create a row object for each data line (skip header)
  for (let i = 1; i < lines.length; i++) {
    const values = lines[i].split(delimiter).map(v => v.trim());
    const rowData = {};

    console.log('[DEBUG] Processing row', i, 'values:', values);

    // Use the smart matching to map each header to predictor
    headers.forEach((header, idx) => {
      if (idx < values.length && header) {
        // Use parseClipboard with single header+value to get the match
        const singleTest = `${header}\n${values[idx]}`;
        const singleResult = parseClipboard(singleTest, currentModel.predictor_names);

        // If we got a match, use it
        if (singleResult.matches && Object.keys(singleResult.matches).length > 0) {
          Object.assign(rowData, singleResult.matches);
        }
      }
    });

    console.log('[DEBUG] Row', i, 'data:', rowData);

    if (Object.keys(rowData).length > 0) {
      rows.push(rowData);
    }
  }

  console.log('[DEBUG] Header-based paste result:', rows);
  return rows;
}

/**
 * Parse range paste (Excel-style without headers)
 */
function parseRangePaste(clipboard, delimiter) {
  const lines = clipboard.trim().split(/\r?\n/);
  const rows = [];

  lines.forEach(line => {
    const values = line.split(delimiter).map(v => v.trim());
    const rowData = {};

    // Map values positionally to predictor names
    values.forEach((value, idx) => {
      if (idx < currentModel.predictor_names.length) {
        const numValue = parseFloat(value);
        if (!isNaN(numValue)) {
          rowData[currentModel.predictor_names[idx]] = numValue;
        }
      }
    });

    if (Object.keys(rowData).length > 0) {
      rows.push(rowData);
    }
  });

  console.log('[DEBUG] Range paste result:', rows);
  return rows;
}

/**
 * Add a new empty row to the grid
 */
export function addRow() {
  if (gridInstance) {
    gridInstance.addRow({});
  }
}

/**
 * Delete selected rows from the grid
 */
export function deleteSelectedRows() {
  if (gridInstance) {
    const selected = gridInstance.getSelectedRows();
    if (selected.length > 0) {
      selected.forEach(row => row.delete());
    } else {
      alert('Please select rows to delete by clicking on them.');
    }
  }
}

/**
 * Clear all rows from the grid
 */
export function clearAllRows() {
  if (gridInstance) {
    if (confirm('Are you sure you want to clear all rows? This cannot be undone.')) {
      gridInstance.clearData();
      gridInstance.addRow({}); // Add one empty row
    }
  }
}

/**
 * Run predictions for all rows in the grid
 * @param {number} coveragePercent - Confidence interval coverage (0-99)
 */
export function predictAllRows(coveragePercent) {
  if (!gridInstance || !currentModel) return;

  const rows = gridInstance.getRows();
  let processedCount = 0;

  rows.forEach((row) => {
    try {
      const rowData = row.getData();

      // Check if all predictors are present
      const predictorValues = new Float64Array(currentModel.predictor_names.length);
      let allPresent = true;

      currentModel.predictor_names.forEach((name, i) => {
        const value = parseFloat(rowData[name]);
        if (isNaN(value) || rowData[name] === undefined || rowData[name] === null || rowData[name] === '') {
          allPresent = false;
        } else {
          predictorValues[i] = value;
        }
      });

      if (!allPresent) {
        // Mark as incomplete
        row.update({
          _mean: { error: 'Missing data' },
          _ci: ''
        });
        return;
      }

      // Run prediction
      const mean = predictMean(currentModel, predictorValues);
      const coverage = coveragePercent / 100;
      const halfWidth = confidenceHalfWidth(currentModel, predictorValues, coverage);

      // Format CI display
      let ciDisplay = '';
      if (coveragePercent > 0) {
        ciDisplay = `± ${halfWidth.toFixed(1)} (${coveragePercent}%)`;
      }

      // Update row with separate columns
      row.update({
        _mean: mean,
        _ci: ciDisplay
      });

      processedCount++;
    } catch (error) {
      console.error('[ERROR] Prediction failed for row', row.getData(), error);
      row.update({
        _mean: { error: `Error: ${error.message}` },
        _ci: ''
      });
    }
  });

  // Show completion message
  if (processedCount > 0) {
    // Use ARIA live region for screen readers
    announceToScreenReader(`Predictions complete: ${processedCount} of ${rows.length} rows processed successfully.`);
  }
}

/**
 * Export grid data to CSV
 * @param {string} modelId - Model identifier for filename
 */
export function exportToCSV(modelId) {
  if (!gridInstance) return;

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, -5);
  const filename = `gp_predictions_${modelId}_${timestamp}.csv`;

  gridInstance.download('csv', filename, {
    bom: true, // Add BOM for Excel compatibility
    delimiter: ',',
  });
}

/**
 * Get the grid instance
 */
export function getGrid() {
  return gridInstance;
}

/**
 * Announce message to screen readers via ARIA live region
 */
function announceToScreenReader(message) {
  let liveRegion = document.getElementById('aria-live-region');
  if (!liveRegion) {
    liveRegion = document.createElement('div');
    liveRegion.id = 'aria-live-region';
    liveRegion.className = 'sr-only';
    liveRegion.setAttribute('aria-live', 'polite');
    liveRegion.setAttribute('aria-atomic', 'true');
    document.body.appendChild(liveRegion);
  }
  liveRegion.textContent = message;
}

/**
 * Extract numeric value from CI string (e.g., "± 12.3 (95%)" -> "12.3")
 */
function extractCIValue(ciString) {
  if (!ciString || ciString === '') return '';

  // Match pattern: ± NUMBER (anything)
  const match = ciString.match(/±\s*([0-9.]+)/);
  if (match && match[1]) {
    return match[1];
  }

  return ciString; // Return as-is if pattern doesn't match
}

/**
 * Copy entire grid data to clipboard with headers
 */
export function copyGridToClipboard() {
  if (!gridInstance || !currentModel) return;

  const rows = gridInstance.getData();
  if (rows.length === 0) {
    alert('No data to copy');
    return;
  }

  // Build header row
  const headers = currentModel.predictor_names.concat(['_mean', '_ci']);
  const headerLabels = currentModel.predictor_names.concat([
    currentModel.response_name || 'Prediction',
    'Confidence Interval'
  ]);

  // Build data rows
  const lines = [headerLabels.join('\t')];

  rows.forEach(rowData => {
    const values = headers.map(field => {
      const val = rowData[field];
      if (val === undefined || val === null) return '';
      if (typeof val === 'object' && val.error) return val.error;

      // Extract numeric value from CI field
      if (field === '_ci') {
        return extractCIValue(val);
      }

      return val;
    });
    lines.push(values.join('\t'));
  });

  const text = lines.join('\n');

  // Copy to clipboard
  navigator.clipboard.writeText(text).then(() => {
    announceToScreenReader('Data copied to clipboard');
    console.log('[DEBUG] Grid data copied to clipboard');
  }).catch(err => {
    console.error('Failed to copy:', err);
    alert('Failed to copy to clipboard');
  });
}

/**
 * Copy a single column to clipboard (without header)
 */
function copyColumnToClipboard(field) {
  if (!gridInstance) return;

  const rows = gridInstance.getData();
  if (rows.length === 0) {
    alert('No data to copy');
    return;
  }

  // Extract column values
  const values = rows.map(rowData => {
    const val = rowData[field];
    if (val === undefined || val === null) return '';
    if (typeof val === 'object' && val.error) return '';

    // Extract numeric value from CI field
    if (field === '_ci') {
      return extractCIValue(val);
    }

    return val;
  }).filter(v => v !== ''); // Remove empty values

  if (values.length === 0) {
    alert('No data in this column');
    return;
  }

  const text = values.join('\n');

  // Copy to clipboard
  navigator.clipboard.writeText(text).then(() => {
    const columnName = field === '_mean' ? (currentModel.response_name || 'Prediction') : 'CI';
    announceToScreenReader(`${columnName} column copied to clipboard`);
    console.log('[DEBUG] Column', field, 'copied to clipboard');
  }).catch(err => {
    console.error('Failed to copy:', err);
    alert('Failed to copy to clipboard');
  });
}
