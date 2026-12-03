import "dotenv/config";
import pg from "pg";

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

try {
  const { rows } = await pool.query(
    `SELECT
      EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = $1) AS available,
      (SELECT default_version FROM pg_available_extensions WHERE name = $1) AS default_version,
      EXISTS (SELECT 1 FROM pg_extension WHERE extname = $1) AS installed,
      has_database_privilege(current_user, current_database(), 'CREATE') AS can_create_extension`,
    ["vector"],
  );
  console.log(JSON.stringify(rows[0]));
} catch (error) {
  console.error("pgvector 能力檢查失敗：", error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
