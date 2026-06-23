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
    width: 120,
    cssClass: 'result-column',
    headerCssClass: 'result-column',
    formatter: function(cell) {
      const value = cell.getValue();
      if (value === undefined || value === null) return '<em class="text-muted">—</em>';
      if (typeof value === 'object' && value.error) return `<span class="error-cell">${value.error}</span>`;
      return typeof value === 'number' ? value.toFixed(1) : value;
    }
  });

  // Add confidence interval column
  columns.push({
    title: 'CI',
    field: '_ci',
    editor: false,
    headerSort: false,
    width: 100,
    cssClass: 'result-column',
    headerCssClass: 'result-column',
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
    height: '400px',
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
  container.addEventListener('paste', (e) => {
    e.preventDefault();
    const clipboard = e.clipboardData.getData('text');
    console.log('[DEBUG] Paste event triggered, clipboard:', clipboard);

    handlePaste(clipboard);
  });

  return gridInstance;
}

/**
 * Handle paste event and update grid
 */
function handlePaste(clipboard) {
  console.log('[DEBUG] handlePaste called');

  const lines = clipboard.trim().split(/\r?\n/);

  // Mode 1: Single value - let Tabulator's default cell editing handle it
  if (lines.length === 1 && !lines[0].includes('\t') && !lines[0].includes(',')) {
    console.log('[DEBUG] Single value paste - skipping custom handler');
    return;
  }

  // Parse the clipboard data
  const result = customPasteParser(clipboard);
  console.log('[DEBUG] Paste result:', result);

  if (result && Array.isArray(result) && result.length > 0) {
    // Clear existing data and add new rows
    gridInstance.clearData();
    gridInstance.setData(result);
  }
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

  // Mode 3: Header-based matching (if first row looks like headers)
  if (lines.length >= 2) {
    const firstRow = lines[0].split(delimiter).map(h => h.trim());
    const hasHeaders = firstRow.some(header => {
      return currentModel.predictor_names.some(predictor =>
        predictor.toLowerCase().includes(header.toLowerCase()) ||
        header.toLowerCase().includes(predictor.toLowerCase())
      );
    });

    if (hasHeaders) {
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

  const rows = gridInstance.getData();
  let processedCount = 0;

  rows.forEach((rowData, idx) => {
    try {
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
        gridInstance.updateData([{
          _id: gridInstance.getRows()[idx].getData()._id,
          _mean: { error: 'Missing data' },
          _ci: ''
        }]);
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
      gridInstance.updateData([{
        _id: gridInstance.getRows()[idx].getData()._id,
        _mean: mean,
        _ci: ciDisplay
      }]);

      processedCount++;
    } catch (error) {
      console.error('[ERROR] Prediction failed for row', idx, error);
      gridInstance.updateData([{
        _id: gridInstance.getRows()[idx].getData()._id,
        _mean: { error: `Error: ${error.message}` },
        _ci: ''
      }]);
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
