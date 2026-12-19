'use strict';

// Keep original program, report and attachment IDs. Only the small records keyed
// by a reusable slot (student/area, room or duty) need a year-specific copy.
module.exports = function migratePlacements(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS next_placements (
      student TEXT PRIMARY KEY REFERENCES accounts(id), name TEXT NOT NULL,
      old_room TEXT NOT NULL, old_number INTEGER, new_room TEXT NOT NULL, new_number INTEGER NOT NULL,
      UNIQUE(new_room,new_number)
    );
    CREATE TABLE IF NOT EXISTS annual_closures (
      year INTEGER PRIMARY KEY, counts TEXT NOT NULL, editor TEXT NOT NULL REFERENCES accounts(id), closed TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS class_history (
      year INTEGER NOT NULL REFERENCES annual_closures(year), account TEXT NOT NULL REFERENCES accounts(id),
      room TEXT NOT NULL, number INTEGER, PRIMARY KEY(year,account,room)
    );
    CREATE TABLE IF NOT EXISTS duty_history (
      year INTEGER NOT NULL REFERENCES annual_closures(year), teacher TEXT NOT NULL REFERENCES accounts(id),
      kind TEXT NOT NULL, scope TEXT NOT NULL, PRIMARY KEY(year,teacher,kind,scope)
    );
    CREATE TABLE IF NOT EXISTS graduates (
      student TEXT PRIMARY KEY REFERENCES accounts(id), year INTEGER NOT NULL REFERENCES annual_closures(year)
    );
    CREATE TABLE IF NOT EXISTS archived_sections (
      year INTEGER NOT NULL REFERENCES annual_closures(year), student TEXT NOT NULL REFERENCES accounts(id),
      area TEXT NOT NULL, version INTEGER NOT NULL, body TEXT NOT NULL, editor TEXT NOT NULL REFERENCES accounts(id),
      updated TEXT NOT NULL, latest INTEGER NOT NULL, PRIMARY KEY(year,student,area,version,latest)
    );
    CREATE TABLE IF NOT EXISTS closed_entries (
      kind TEXT NOT NULL, id TEXT NOT NULL, year INTEGER NOT NULL REFERENCES annual_closures(year),
      PRIMARY KEY(kind,id)
    ) WITHOUT ROWID;
    DROP VIEW active_programs;
    DROP VIEW active_activities;
    CREATE VIEW IF NOT EXISTS current_programs AS SELECT * FROM programs p
      WHERE NOT EXISTS (SELECT 1 FROM closed_entries WHERE kind='program' AND id=p.id);
    CREATE VIEW IF NOT EXISTS current_activities AS SELECT * FROM activities a
      WHERE NOT EXISTS (SELECT 1 FROM closed_entries WHERE kind='activity' AND id=a.id);
    CREATE VIEW active_programs AS SELECT * FROM current_programs WHERE id NOT IN (SELECT id FROM trashed_programs);
    CREATE VIEW active_activities AS SELECT a.* FROM current_activities a
      WHERE a.id NOT IN (SELECT id FROM trashed_classwork)
      AND NOT EXISTS (SELECT 1 FROM program_steps s JOIN trashed_programs t ON t.id=s.program WHERE s.activity=a.id);
    PRAGMA user_version=9;
  `);
};
