// Human labels for markets and selections (i18n).
import { t } from './i18n.js';
import { line as fmtLine } from './format.js';

/** Market title, e.g. "Gola gjithsej mbi/nën 2.5". */
export function marketTitle(type, line, match) {
  const signed = type === 'AH';
  return t(`market.${type}`, {
    line: line == null ? '' : fmtLine(line, signed),
    team: type === 'TT_AWAY' ? match?.away?.name : match?.home?.name,
  }).trim();
}

/** Short label on an odds button (compact = match list, where the column header names the market). */
export function buttonLabel(type, line, key, match, compact = false) {
  if (compact && type === 'OU') return t(`sel.short.${key}`);
  switch (type) {
    case 'OU':
    case 'TT_HOME':
    case 'TT_AWAY':
      return t(`sel.${key}`, { line: fmtLine(line) });
    case 'BTTS':
      return t(`sel.short.${key}`);
    case 'CS':
      return key === 'other' ? t('sel.other') : key;
    case 'AH':
      return key === 'home' ? `1 ${fmtLine(line, true)}` : `2 ${fmtLine(-line, true)}`;
    case 'DNB':
      return key;
    default:
      return key; // 1X2, DC, HT1X2, HTFT keys are already standard notation
  }
}

/** Full selection label for the bet slip / my bets, e.g. "Kreshta United −1.5". */
export function selectionLabel(type, line, key, match) {
  const home = match?.home?.name ?? match?.home ?? '1';
  const away = match?.away?.name ?? match?.away ?? '2';
  const team = (k) => (k === '1' ? home : k === '2' ? away : t('sel.draw'));
  switch (type) {
    case '1X2':
    case 'HT1X2':
    case 'DNB':
      return team(key);
    case 'AH':
      return key === 'home' ? `${home} ${fmtLine(line, true)}` : `${away} ${fmtLine(-line, true)}`;
    case 'OU':
    case 'TT_HOME':
    case 'TT_AWAY':
      return t(`sel.${key}`, { line: fmtLine(line) });
    case 'BTTS':
      return t(`sel.${key}`);
    case 'CS':
      return key === 'other' ? t('sel.other') : key;
    default:
      return key;
  }
}
