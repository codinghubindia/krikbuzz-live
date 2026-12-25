import type pg from 'pg';
import { playerProfiles } from '../match.ts';

export async function seedReferenceData(pool: pg.Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    await client.query(
      `INSERT INTO teams (code, name, short_name, color_primary)
       VALUES ('IND', 'India', 'IND', '#1E88E5'),
              ('AUS', 'Australia', 'AUS', '#F4B400')
       ON CONFLICT (code) DO NOTHING`,
    );

    for (const p of Object.values(playerProfiles)) {
      const id = `${p.team.toLowerCase()}_${p.name.toLowerCase()}`;
      await client.query(
        `INSERT INTO players (id, team_code, name, role, batting_order, batting_skill, bowling_skill)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (id) DO UPDATE SET
           batting_order = EXCLUDED.batting_order,
           batting_skill = EXCLUDED.batting_skill,
           bowling_skill = EXCLUDED.bowling_skill`,
        [id, p.team, p.name, p.role, p.battingOrder, p.battingSkill, p.bowlingSkill],
      );
    }

    await client.query(
      `INSERT INTO matches (id, name, format, status, last_seq)
       VALUES ('demo', 'India vs Australia · Live T20', 'T20', 'live', 0)
       ON CONFLICT (id) DO NOTHING`,
    );

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
