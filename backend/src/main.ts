import pg from 'pg';
import { loadConfig } from './config/env.ts';
import { provisionAdminFromEnv } from './auth/bootstrap.ts';
import { runMigrations } from './db/migrate.ts';
import { seedReferenceData } from './db/seed.ts';
import { PgMatchRepository, PgUserRepository } from './db/repositories.ts';
import { createBackend } from './server.ts';
import { SimulatorRunner } from './simulator/runner.ts';

async function main() {
  const config = loadConfig();

  let pool: pg.Pool | null = null;
  let matchRepo: PgMatchRepository | undefined;
  let pgUsers: PgUserRepository | undefined;

  if (config.storageDriver === 'postgres') {
    pool = new pg.Pool({ connectionString: config.databaseUrl });
    const applied = await runMigrations(pool);
    if (applied.length) console.log('Applied PG migrations:', applied.join(', '));
    await seedReferenceData(pool);
    matchRepo = new PgMatchRepository(pool, 'demo');
    await matchRepo.init();
    pgUsers = new PgUserRepository(pool);
  }

  const backend = createBackend(config.dbPath, {
    jwtSecret: config.jwtSecret,
    jwtExpiresIn: config.jwtExpiresIn,
    matchRepo,
    users: pgUsers,
    onViewerActivity: () => runner.notifyViewerActivity(),
  });

  const adminProvisioned = await provisionAdminFromEnv(backend.users, {
    adminEmail: config.adminEmail,
    adminPassword: config.adminPassword,
    adminName: config.adminName,
  });
  if (adminProvisioned) {
    console.log('Provisioned admin account from environment:', config.adminEmail);
  }

  const runner = new SimulatorRunner({
    config: {
      mode: config.simulationMode,
      intervalMs: config.ballIntervalMs,
      idleGracePeriodMs: config.idleGracePeriodMs,
    },
    tick: () => backend.tickAsync(),
    getActiveViewers: () => backend.activeViewers(),
    onTick: (b) => {
      console.log(
        '#' + b.seq,
        'game',
        b.gameId,
        b.team,
        b.score.runs + '/' + b.score.wickets,
        '(' + b.score.overs + ')',
        b.batter,
        b.wicket ?? b.extraType ?? '',
        '+' + b.runs,
      );
    },
    onError: (err) => {
      console.error('Simulator tick failed:', err);
    },
    onStateChange: (state) => {
      console.log('Simulator state:', state, 'mode:', config.simulationMode);
    },
  });

  backend.server.listen(config.port, config.host, () => {
    console.log(
      `Krikbuzz Live listening on ${config.host}:${config.port} (storage=${config.storageDriver}, mode=${config.simulationMode}, interval=${config.ballIntervalMs}ms)`,
    );
    runner.start();
    async function stop() {
      runner.stop();
      backend.close();
      if (pool) await pool.end();
    }
    process.once('SIGINT', () => void stop());
    process.once('SIGTERM', () => void stop());
  });
}

main().catch((err) => {
  console.error('Startup failed:', err);
  process.exit(1);
});
