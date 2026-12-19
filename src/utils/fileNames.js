/**
 * Sanitize a user-provided PNG filename while preserving Unicode letters
 * (including Thai). The result is a single safe filename, never a path.
 */
function sanitizePngName(rawName) {
  let input = String(rawName || '').normalize('NFC').trim();
  // Treat both Windows and POSIX separators as path separators, then keep only
  // the final component. This also makes behavior consistent on both systems.
  input = input.split(/[\\/]/).pop() || '';
  input = input.replace(/\.png$/i, '');
  input = input
    .replace(/[<>:"|?*\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^\.+/, '')
    .replace(/[. ]+$/g, '')
    .trim();

  // Keep filenames manageable on Windows while retaining Thai characters.
  input = Array.from(input).slice(0, 120).join('').replace(/[. ]+$/g, '');
  if (!input) input = `cap_${Date.now()}`;
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(input)) input = `_${input}`;
  return `${input}.png`;
}

module.exports = { sanitizePngName };
