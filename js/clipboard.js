// Clipboard Handling - Parse and fill form from clipboard data

/**
 * Parse clipboard text and extract predictor values
 * @param {string} text - Clipboard text
 * @param {Array<string>} predictorNames - Array of predictor names
 * @returns {Object} Object mapping predictor names to values
 */
export function parseClipboard(text, predictorNames) {
  const matches = {};
  const lines = text.trim().split(/\r?\n/);

  if (lines.length === 0) return matches;

  // Detect delimiter (tab or comma)
  const firstLine = lines[0];
  const delimiter = firstLine.includes('\t') ? '\t' : ',';

  if (lines.length === 1) {
    // Format A: values only (single row)
    const values = firstLine.split(delimiter).map(v => v.trim());
    if (values.length === predictorNames.length) {
      // Map positionally
      predictorNames.forEach((name, idx) => {
        const value = parseFloat(values[idx]);
        if (!isNaN(value)) {
          matches[name] = value;
        }
      });
    }
  } else if (lines.length >= 2) {
    // Format B: header + data (two or more rows)
    const headers = lines[0].split(delimiter).map(h => h.trim().toLowerCase());
    const values = lines[1].split(delimiter).map(v => v.trim());

    // Match headers to predictor names (case-insensitive substring match)
    headers.forEach((header, idx) => {
      if (idx < values.length) {
        const value = parseFloat(values[idx]);
        if (!isNaN(value)) {
          // Find matching predictor name
          const matchingName = predictorNames.find(name =>
            name.toLowerCase().includes(header) || header.includes(name.toLowerCase())
          );
          if (matchingName) {
            matches[matchingName] = value;
          }
        }
      }
    });
  }

  return matches;
}

/**
 * Check clipboard and update paste button visibility
 * @param {Object} model - GP model object
 * @param {HTMLButtonElement} pasteButton - Paste button element
 * @param {Function} onPasteCallback - Callback function to fill form
 */
export async function checkClipboard(model, pasteButton, onPasteCallback) {
  try {
    const text = await navigator.clipboard.readText();
    const matches = parseClipboard(text, model.predictor_names || []);

    if (Object.keys(matches).length > 0) {
      pasteButton.style.display = 'block';
      pasteButton.onclick = () => onPasteCallback(matches);
    } else {
      pasteButton.style.display = 'none';
    }
  } catch (error) {
    // Clipboard access denied or not available
    pasteButton.style.display = 'none';
  }
}

/**
 * Setup clipboard monitoring
 * @param {Object} model - GP model object
 * @param {HTMLButtonElement} pasteButton - Paste button element
 * @param {Function} onPasteCallback - Callback function to fill form
 */
export function setupClipboardMonitoring(model, pasteButton, onPasteCallback) {
  // Check on visibility change
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && model) {
      checkClipboard(model, pasteButton, onPasteCallback);
    }
  });

  // Check on focus
  window.addEventListener('focus', () => {
    if (model) {
      checkClipboard(model, pasteButton, onPasteCallback);
    }
  });

  // Initial check
  if (model) {
    checkClipboard(model, pasteButton, onPasteCallback);
  }
}
