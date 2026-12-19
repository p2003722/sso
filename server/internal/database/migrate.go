package database

import (
	"database/sql"
	"embed"
	"fmt"
	"io/fs"
	"log"
	"path"
	"sort"
	"strconv"
	"strings"
)

//go:embed migrations/*.sql
var migrationsFS embed.FS

const schemaVersionTable = "schema_migrations"

// RunMigrations applies all pending database migrations.
// Uses a simple, self-contained migration runner that works with any database/sql driver.
// Migrations are embedded SQL files from the migrations/ directory.
// Returns the current version after migration.
func RunMigrations(sqlDB *sql.DB) (uint, error) {
	// Ensure the schema_migrations table exists
	if _, err := sqlDB.Exec(`
		CREATE TABLE IF NOT EXISTS ` + schemaVersionTable + ` (
			version  INTEGER NOT NULL PRIMARY KEY,
			dirty    BOOLEAN NOT NULL DEFAULT FALSE
		)
	`); err != nil {
		return 0, fmt.Errorf("create schema_migrations table: %w", err)
	}

	// Check current state
	currentVersion, isDirty, err := getVersion(sqlDB)
	if err != nil {
		return 0, fmt.Errorf("get current version: %w", err)
	}
	if isDirty {
		return 0, fmt.Errorf("database is in a dirty state at version %d — manual intervention required", currentVersion)
	}

	// Discover available migrations
	migrations, err := discoverMigrations()
	if err != nil {
		return 0, fmt.Errorf("discover migrations: %w", err)
	}

	if len(migrations) == 0 {
		log.Println("No migration files found")
		return currentVersion, nil
	}

	// Apply pending migrations
	applied := 0
	for _, m := range migrations {
		if m.version <= currentVersion {
			continue
		}

		log.Printf("Applying migration %06d: %s", m.version, m.name)

		// Mark dirty BEFORE executing
		if err := setVersion(sqlDB, m.version, true); err != nil {
			return currentVersion, fmt.Errorf("set dirty version %d: %w", m.version, err)
		}

		// Execute migration SQL
		if err := execMigrationSQL(sqlDB, m.upFile); err != nil {
			return m.version, fmt.Errorf("migration %06d failed: %w", m.version, err)
		}

		// Mark clean AFTER executing
		if err := setVersion(sqlDB, m.version, false); err != nil {
			return m.version, fmt.Errorf("set clean version %d: %w", m.version, err)
		}

		applied++
	}

	finalVersion, _, _ := getVersion(sqlDB)
	if applied > 0 {
		log.Printf("Applied %d migration(s), now at version %d", applied, finalVersion)
	} else {
		log.Printf("Database schema is up to date (version %d)", finalVersion)
	}

	return finalVersion, nil
}

// MigrateDown rolls back the last applied migration. Useful for development.
func MigrateDown(sqlDB *sql.DB) error {
	currentVersion, isDirty, err := getVersion(sqlDB)
	if err != nil {
		return fmt.Errorf("get current version: %w", err)
	}
	if isDirty {
		return fmt.Errorf("database is in a dirty state at version %d", currentVersion)
	}
	if currentVersion == 0 {
		return fmt.Errorf("no migrations to rollback")
	}

	migrations, err := discoverMigrations()
	if err != nil {
		return fmt.Errorf("discover migrations: %w", err)
	}

	// Find the migration matching current version
	var target *migration
	for i := range migrations {
		if migrations[i].version == currentVersion {
			target = &migrations[i]
			break
		}
	}
	if target == nil || target.downFile == "" {
		return fmt.Errorf("no down migration found for version %d", currentVersion)
	}

	log.Printf("Rolling back migration %06d: %s", target.version, target.name)

	// Mark dirty
	if err := setVersion(sqlDB, currentVersion, true); err != nil {
		return fmt.Errorf("set dirty: %w", err)
	}

	// Execute down SQL
	if err := execMigrationSQL(sqlDB, target.downFile); err != nil {
		return fmt.Errorf("rollback %06d failed: %w", currentVersion, err)
	}

	// Find previous version
	prevVersion := uint(0)
	for _, m := range migrations {
		if m.version < currentVersion {
			prevVersion = m.version
		}
	}

	if prevVersion == 0 {
		// No previous version — remove row
		if _, err := sqlDB.Exec("DELETE FROM "+schemaVersionTable); err != nil {
			return fmt.Errorf("clear version: %w", err)
		}
	} else {
		if err := setVersion(sqlDB, prevVersion, false); err != nil {
			return fmt.Errorf("set previous version: %w", err)
		}
	}

	return nil
}

// --- internal helpers ---

type migration struct {
	version  uint
	name     string
	upFile   string
	downFile string
}

func discoverMigrations() ([]migration, error) {
	entries, err := fs.ReadDir(migrationsFS, "migrations")
	if err != nil {
		return nil, fmt.Errorf("read migrations dir: %w", err)
	}

	migrationMap := make(map[uint]*migration)

	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		name := entry.Name()
		if !strings.HasSuffix(name, ".sql") {
			continue
		}

		// Parse: 000001_init_schema.up.sql or 000001_init_schema.down.sql
		parts := strings.SplitN(name, "_", 2)
		if len(parts) < 2 {
			continue
		}

		ver, err := strconv.ParseUint(parts[0], 10, 64)
		if err != nil {
			continue
		}
		version := uint(ver)

		rest := parts[1] // e.g. "init_schema.up.sql"

		m, ok := migrationMap[version]
		if !ok {
			m = &migration{version: version}
			migrationMap[version] = m
		}

		filePath := path.Join("migrations", name)

		if strings.HasSuffix(rest, ".up.sql") {
			m.name = strings.TrimSuffix(rest, ".up.sql")
			m.upFile = filePath
		} else if strings.HasSuffix(rest, ".down.sql") {
			if m.name == "" {
				m.name = strings.TrimSuffix(rest, ".down.sql")
			}
			m.downFile = filePath
		}
	}

	// Sort by version
	result := make([]migration, 0, len(migrationMap))
	for _, m := range migrationMap {
		if m.upFile != "" { // Only include migrations that have an up file
			result = append(result, *m)
		}
	}
	sort.Slice(result, func(i, j int) bool {
		return result[i].version < result[j].version
	})

	return result, nil
}

func getVersion(sqlDB *sql.DB) (uint, bool, error) {
	var version uint
	var dirty bool

	row := sqlDB.QueryRow("SELECT version, dirty FROM " + schemaVersionTable + " ORDER BY version DESC LIMIT 1")
	err := row.Scan(&version, &dirty)
	if err == sql.ErrNoRows {
		return 0, false, nil
	}
	if err != nil {
		return 0, false, err
	}
	return version, dirty, nil
}

func setVersion(sqlDB *sql.DB, version uint, dirty bool) error {
	tx, err := sqlDB.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()

	if _, err := tx.Exec("DELETE FROM " + schemaVersionTable); err != nil {
		return err
	}
	if _, err := tx.Exec("INSERT INTO "+schemaVersionTable+" (version, dirty) VALUES (?, ?)", version, dirty); err != nil {
		return err
	}
	return tx.Commit()
}

func execMigrationSQL(sqlDB *sql.DB, filePath string) error {
	content, err := migrationsFS.ReadFile(filePath)
	if err != nil {
		return fmt.Errorf("read migration file %s: %w", filePath, err)
	}

	// Execute the entire SQL content.
	// SQLite supports executing multiple statements in one Exec call.
	_, err = sqlDB.Exec(string(content))
	if err != nil {
		return fmt.Errorf("execute %s: %w", filePath, err)
	}

	return nil
}
