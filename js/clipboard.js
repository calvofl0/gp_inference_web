// Clipboard Handling - Parse and fill form from clipboard data

/**
 * Calculate similarity score between two strings (case-insensitive)
 * Higher score = better match
 * Scoring hierarchy (GUARANTEED to prioritize exact matches):
 *   1000: Exact match (case-insensitive)
 *   500+: Substring match (one contains the other)
 *   300+: First token matches (e.g., "WBC" in "WBC_10^3_uL")
 *   <100: Fuzzy/partial matches
 *
 * @param {string} str1 - First string
 * @param {string} str2 - Second string
 * @returns {number} Similarity score
 */
function similarityScore(str1, str2) {
  const s1 = str1.toLowerCase();
  const s2 = str2.toLowerCase();

  // EXACT MATCH - always wins (score: 1000)
  if (s1 === s2) return 1000;

  // Substring match - one contains the other completely
  // This catches cases like "weight" matching "weight_kg"
  // Score: 500-499 (depending on length difference)
  if (s1.includes(s2) || s2.includes(s1)) {
    // Penalize by length difference to prefer closer matches
    return 500 - Math.abs(s1.length - s2.length);
  }

  // Token-based matching for underscore/space separated names
  const tokens1 = s1.split(/[_\s]+/).filter(t => t.length > 0);
  const tokens2 = s2.split(/[_\s]+/).filter(t => t.length > 0);

  // FIRST TOKEN MATCH - most important (e.g., "WBC" vs "PLT")
  // This is the measurement name, units come later
  // Score: 300-299 (depending on length difference)
  if (tokens1.length > 0 && tokens2.length > 0 && tokens1[0] === tokens2[0]) {
    // Only if the first token is meaningful (not just "a", "x", etc.)
    if (tokens1[0].length >= 2) {
      return 300 - Math.abs(s1.length - s2.length);
    }
  }

  // Levenshtein distance based similarity for fuzzy matching
  // Useful for typos like "weigth" vs "weight"
  // Score: 0-99
  const maxLen = Math.max(s1.length, s2.length);
  if (maxLen === 0) return 0;

  const distance = levenshteinDistance(s1, s2);
  // Cap at 99 to ensure it never beats first-token matches
  return Math.min(99, Math.max(0, 100 - distance * 10));
}

/**
 * Calculate Levenshtein distance between two strings
 * @param {string} str1 - First string
 * @param {string} str2 - Second string
 * @returns {number} Edit distance
 */
function levenshteinDistance(str1, str2) {
  const matrix = [];

  for (let i = 0; i <= str2.length; i++) {
    matrix[i] = [i];
  }

  for (let j = 0; j <= str1.length; j++) {
    matrix[0][j] = j;
  }

  for (let i = 1; i <= str2.length; i++) {
    for (let j = 1; j <= str1.length; j++) {
      if (str2.charAt(i - 1) === str1.charAt(j - 1)) {
        matrix[i][j] = matrix[i - 1][j - 1];
      } else {
        matrix[i][j] = Math.min(
          matrix[i - 1][j - 1] + 1, // substitution
          matrix[i][j - 1] + 1,     // insertion
          matrix[i - 1][j] + 1      // deletion
        );
      }
    }
  }

  return matrix[str2.length][str1.length];
}

/**
 * Parse clipboard text and extract predictor values
 * @param {string} text - Clipboard text
 * @param {Array<string>} predictorNames - Array of predictor names
 * @returns {Object} Object mapping predictor names to values
 */
export function parseClipboard(text, predictorNames) {
  const matches = {};
  const matchInfo = {
    matchedHeaders: [],
    unmatchedHeaders: [],
    matchedPredictors: [],
    unmatchedPredictors: [...predictorNames]
  };

  const lines = text.trim().split(/\r?\n/);

  console.log('[DEBUG] parseClipboard - lines:', lines); // DEBUG

  if (lines.length === 0) return { matches, matchInfo };

  // Detect delimiter (tab or comma)
  const firstLine = lines[0];
  const delimiter = firstLine.includes('\t') ? '\t' : ',';
  console.log('[DEBUG] Detected delimiter:', delimiter === '\t' ? 'TAB' : 'COMMA'); // DEBUG

  if (lines.length === 1) {
    // Format A: values only (single row)
    const values = firstLine.split(delimiter).map(v => v.trim());
    console.log('[DEBUG] Format A - values:', values); // DEBUG
    console.log('[DEBUG] Expected number of predictors:', predictorNames.length); // DEBUG

    if (values.length === predictorNames.length) {
      // Map positionally
      predictorNames.forEach((name, idx) => {
        const value = parseFloat(values[idx]);
        if (!isNaN(value)) {
          matches[name] = value;
          matchInfo.matchedPredictors.push(name);
        }
      });
      matchInfo.unmatchedPredictors = [];
      console.log('[DEBUG] Format A matched positionally'); // DEBUG
    } else {
      console.log('[DEBUG] Format A - length mismatch:', values.length, 'vs', predictorNames.length); // DEBUG
    }
  } else if (lines.length >= 2) {
    // Format B: header + data (two or more rows)
    const headers = lines[0].split(delimiter).map(h => h.trim());
    const values = lines[1].split(delimiter).map(v => v.trim());
    console.log('[DEBUG] Format B - headers:', headers); // DEBUG
    console.log('[DEBUG] Format B - values:', values); // DEBUG

    const usedPredictors = new Set();

    // For each header, find the best matching predictor
    headers.forEach((header, idx) => {
      if (idx < values.length && header) {
        const value = parseFloat(values[idx]);

        console.log('[DEBUG] Processing column ' + idx + ': header="' + header + '", value="' + values[idx] + '"'); // DEBUG

        if (isNaN(value)) {
          console.log('[DEBUG] Skipping header "' + header + '" - invalid value'); // DEBUG
          return;
        }

        // Find best match among unused predictors
        let bestMatch = null;
        let bestScore = 0;
        const threshold = 100; // Minimum score to consider a match

        // Show all scores for debugging
        const allScores = [];
        predictorNames.forEach(predictor => {
          if (!usedPredictors.has(predictor)) {
            const score = similarityScore(header, predictor);
            allScores.push({ predictor, score });
            if (score > bestScore && score >= threshold) {
              bestScore = score;
              bestMatch = predictor;
            }
          }
        });

        // Show top 3 matches for this header
        allScores.sort((a, b) => b.score - a.score);
        const topMatches = allScores.slice(0, 3).map(s => s.predictor + ' (' + s.score + ')').join(', ');
        console.log('[DEBUG] Top matches for "' + header + '": ' + topMatches); // DEBUG

        if (bestMatch) {
          matches[bestMatch] = value;
          usedPredictors.add(bestMatch);
          matchInfo.matchedHeaders.push(header);
          matchInfo.matchedPredictors.push(bestMatch);
          console.log('[DEBUG] ✓ Matched header "' + header + '" (col ' + idx + ') to predictor "' + bestMatch + '" with value ' + value + ' (score: ' + bestScore + ')'); // DEBUG
        } else {
          matchInfo.unmatchedHeaders.push(header);
          console.log('[DEBUG] ✗ No match found for header "' + header + '"'); // DEBUG
        }
      }
    });

    // Update unmatched predictors
    matchInfo.unmatchedPredictors = predictorNames.filter(p => !usedPredictors.has(p));
  }

  return { matches, matchInfo };
}

/**
 * Check clipboard and update paste button visibility
 * @param {Object} model - GP model object
 * @param {HTMLButtonElement} pasteButton - Paste button element
 * @param {Function} onPasteCallback - Callback function to fill form
 */
export async function checkClipboard(model, pasteButton, onPasteCallback) {
  console.log('[DEBUG] Checking clipboard...'); // DEBUG
  try {
    const text = await navigator.clipboard.readText();
    console.log('[DEBUG] Clipboard text:', text); // DEBUG
    console.log('[DEBUG] Predictor names:', model.predictor_names); // DEBUG

    const matches = parseClipboard(text, model.predictor_names || []);
    console.log('[DEBUG] Parsed matches:', matches); // DEBUG
    console.log('[DEBUG] Number of matches:', Object.keys(matches).length); // DEBUG

    if (Object.keys(matches).length > 0) {
      pasteButton.style.display = 'block';
      pasteButton.onclick = () => onPasteCallback(matches);
      console.log('[DEBUG] Paste button shown'); // DEBUG
    } else {
      pasteButton.style.display = 'none';
      console.log('[DEBUG] No matches found, paste button hidden'); // DEBUG
    }
  } catch (error) {
    // Clipboard access denied or not available
    console.log('[DEBUG] Clipboard error:', error); // DEBUG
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
  console.log('[DEBUG] Setting up clipboard monitoring'); // DEBUG

  // Check on visibility change
  document.addEventListener('visibilitychange', () => {
    console.log('[DEBUG] visibilitychange event, hidden:', document.hidden); // DEBUG
    if (!document.hidden && model) {
      checkClipboard(model, pasteButton, onPasteCallback);
    }
  });

  // Check on focus
  window.addEventListener('focus', () => {
    console.log('[DEBUG] focus event'); // DEBUG
    if (model) {
      checkClipboard(model, pasteButton, onPasteCallback);
    }
  });

  // Initial check
  if (model) {
    console.log('[DEBUG] Running initial clipboard check'); // DEBUG
    checkClipboard(model, pasteButton, onPasteCallback);
  }
}
