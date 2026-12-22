import { loadConfig } from '../src/config';
import { createPool } from '../src/db/pool';
import { runMigrations, syncCatalog } from '../src/db/migrate';

async function main(): Promise<void> {
  const db = createPool(loadConfig().db);
  try {
    const result = await runMigrations(db, undefined, (m) => console.log(m));
    await syncCatalog(db);
    console.log(`migrations: ${result.applied.length} applied, ${result.skipped.length} already present; role catalog synced`);
  } finally {
    await db.end();
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
