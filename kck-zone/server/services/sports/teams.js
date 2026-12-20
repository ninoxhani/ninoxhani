// Fictional leagues and teams (no real clubs, leagues or players).
// rating_attack > 1 scores more than average; rating_defense > 1 concedes more than average.
export const LEAGUES = {
  'Liga Orion': [
    ['Valbor FC', 'VAL', 1.28, 0.82], ['Kreshta United', 'KRE', 1.18, 0.9], ['Marenë City', 'MAR', 1.1, 0.95],
    ['Dardhëz Athletic', 'DAR', 1.02, 1.0], ['Lumora SC', 'LUM', 0.98, 1.02], ['Zhurvik Rovers', 'ZHU', 0.95, 1.08],
    ['Bregu i Kaltër', 'BRE', 0.9, 1.1], ['Oltera FC', 'OLT', 0.86, 1.16], ['Venisa Sporting', 'VEN', 0.82, 1.2],
    ['Grykë Stars', 'GRY', 0.78, 1.25],
  ],
  'Liga Meteor': [
    ['Meteor Arkan', 'ARK', 1.32, 0.8], ['Siriona FC', 'SIR', 1.2, 0.88], ['Kodra e Artë', 'KOD', 1.12, 0.92],
    ['Velmar United', 'VEL', 1.05, 0.98], ['Torva City', 'TOR', 1.0, 1.0], ['Nimbus Athletic', 'NIM', 0.96, 1.05],
    ['Kaltrina SC', 'KAL', 0.92, 1.1], ['Rrufeja FC', 'RRU', 0.88, 1.14], ['Albidor Rangers', 'ALB', 0.84, 1.18],
    ['Zefir United', 'ZEF', 0.8, 1.24],
  ],
  'Liga Neon': [
    ['Neon Pulse FC', 'NEO', 1.3, 0.84], ['Cyan Harbor', 'CYA', 1.22, 0.86], ['Voltara SC', 'VOL', 1.14, 0.93],
    ['Lumen City', 'LMN', 1.06, 0.97], ['Prizma United', 'PRI', 1.0, 1.02], ['Kristal Athletic', 'KRI', 0.95, 1.06],
    ['Fotona FC', 'FOT', 0.91, 1.09], ['Spektra Rovers', 'SPE', 0.87, 1.13], ['Ionik SC', 'ION', 0.83, 1.19],
    ['Laser Valley', 'LAS', 0.79, 1.22],
  ],
  'Liga Vertigo': [
    ['Vertigo Hawks', 'VER', 1.26, 0.83], ['Kulmi FC', 'KUL', 1.19, 0.89], ['Shkëmbi i Zi', 'SHK', 1.11, 0.91],
    ['Ajrora United', 'AJR', 1.04, 0.99], ['Qielli FC', 'QIE', 1.0, 1.01], ['Majë Athletic', 'MAJ', 0.97, 1.04],
    ['Erëza City', 'ERE', 0.93, 1.08], ['Stuhia SC', 'STU', 0.89, 1.12], ['Horizonte FC', 'HOR', 0.85, 1.17],
    ['Lartësia FC', 'LAR', 0.8, 1.23],
  ],
};

export const LEAGUE_NAMES = Object.keys(LEAGUES);

/** Insert any missing fictional team (existing rows, possibly edited by an admin, are kept). */
export function ensureTeams(db) {
  const insert = db.prepare(
    `INSERT INTO teams (name, short_name, league_name, rating_attack, rating_defense)
     VALUES (?, ?, ?, ?, ?) ON CONFLICT(name) DO NOTHING`,
  );
  let added = 0;
  db.transaction(() => {
    for (const [league, teams] of Object.entries(LEAGUES)) {
      for (const [name, short, att, def] of teams) added += insert.run(name, short, league, att, def).changes;
    }
  }).immediate();
  return added;
}
