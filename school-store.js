'use strict';

// One academic year is active at a time. Roles can be combined, independently
// of the memberships used for original classroom assignments.
function migrateSchool(db) {
  db.exec(`
    CREATE TABLE school_settings (id INTEGER PRIMARY KEY CHECK(id=1), year INTEGER NOT NULL, revision INTEGER NOT NULL);
    INSERT INTO school_settings VALUES (1,2027,1);
    CREATE TABLE school_rooms (room TEXT PRIMARY KEY, grade INTEGER NOT NULL, num INTEGER NOT NULL, UNIQUE(grade,num));
    CREATE TABLE staff_roles (
      teacher TEXT NOT NULL REFERENCES accounts(id), kind TEXT NOT NULL CHECK(kind IN ('home','lead')),
      scope TEXT NOT NULL, PRIMARY KEY(teacher,kind,scope)
    );
    CREATE TABLE programs (
      id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES accounts(id), title TEXT NOT NULL,
      category TEXT NOT NULL, subject TEXT NOT NULL, day TEXT NOT NULL, guide TEXT NOT NULL,
      grade INTEGER NOT NULL, mode TEXT NOT NULL CHECK(mode IN ('direct','first','select')),
      capacity INTEGER NOT NULL, closes TEXT NOT NULL, created TEXT NOT NULL
    );
    CREATE TABLE program_steps (
      activity TEXT PRIMARY KEY REFERENCES activities(id), program TEXT NOT NULL REFERENCES programs(id),
      position INTEGER NOT NULL, label TEXT NOT NULL, deadline TEXT NOT NULL, UNIQUE(program,position)
    );
    CREATE TABLE participants (
      program TEXT NOT NULL REFERENCES programs(id), student TEXT NOT NULL REFERENCES accounts(id),
      state TEXT NOT NULL CHECK(state IN ('pending','accepted','rejected')), applied TEXT NOT NULL,
      PRIMARY KEY(program,student)
    );
    CREATE TABLE observations (
      id TEXT PRIMARY KEY, student TEXT NOT NULL REFERENCES accounts(id), author TEXT NOT NULL REFERENCES accounts(id),
      area TEXT NOT NULL, day TEXT NOT NULL, body TEXT NOT NULL, created TEXT NOT NULL
    );
    CREATE TABLE student_sections (
      student TEXT NOT NULL REFERENCES accounts(id), area TEXT NOT NULL, body TEXT NOT NULL,
      editor TEXT NOT NULL REFERENCES accounts(id), updated TEXT NOT NULL, version INTEGER NOT NULL,
      PRIMARY KEY(student,area)
    );
    CREATE TABLE ai_keys (
      owner TEXT PRIMARY KEY REFERENCES accounts(id), provider TEXT NOT NULL, model TEXT NOT NULL, encrypted TEXT NOT NULL,
      updated TEXT NOT NULL, shared INTEGER NOT NULL CHECK(shared IN (0,1))
    );
    CREATE UNIQUE INDEX school_ai_key ON ai_keys(shared) WHERE shared=1;
    CREATE TABLE report_edits (
      activity TEXT NOT NULL, student TEXT NOT NULL, version INTEGER NOT NULL,
      editor TEXT NOT NULL REFERENCES accounts(id), edited TEXT NOT NULL, original TEXT NOT NULL,
      PRIMARY KEY(activity,student,version), FOREIGN KEY(activity,student) REFERENCES records(activity,student)
    );
    CREATE INDEX records_by_student ON records(student,activity);
    CREATE INDEX membership_by_room ON memberships(room,account);
    CREATE INDEX activities_by_room ON activities(room,day);
    CREATE INDEX participant_by_student ON participants(student,state,program);
    CREATE INDEX participant_by_program ON participants(program,state);
    CREATE INDEX programs_by_owner ON programs(owner);
    CREATE INDEX observations_by_student ON observations(student,day);
    PRAGMA user_version=5;
  `);
  const counts = [10,10,10];
  for (const {room} of db.prepare('SELECT DISTINCT room FROM memberships').all()) {
    const m = /^(\d+)학년 (\d+)반$/.exec(room);
    if (m && +m[1] <= 12 && +m[1] > 0 && +m[2] <= 99) {
      while (counts.length < +m[1]) counts.push(1);
      counts[+m[1]-1] = Math.max(counts[+m[1]-1], +m[2]);
    }
  }
  writeRooms(db, counts);
}

function writeRooms(db, counts) {
  const insert = db.prepare('INSERT INTO school_rooms VALUES (?,?,?)');
  db.exec('DELETE FROM school_rooms');
  counts.forEach((n,i) => {
    for (let k=1; k<=n; k++) insert.run((i+1)+'학년 '+k+'반',i+1,k);
  });
}

function structure(db) {
  const {year,revision} = db.prepare('SELECT year,revision FROM school_settings').get();
  const rooms = db.prepare('SELECT * FROM school_rooms ORDER BY grade,num').all();
  const counts = db.prepare('SELECT count(*) AS n FROM school_rooms GROUP BY grade ORDER BY grade').all().map(r=>r.n);
  return { year, revision, rooms, counts, from:year+'-03-01', until:(year+1)+'-03-01' };
}

function checkRoom(db, name, reject) {
  const room = name.replace(/^(\d+)\s*학년\s*(\d+)\s*반$/,'$1-$2').replace(/^(\d+)\s*-\s*(\d+)$/,(_,g,n)=>Number(g)+'학년 '+Number(n)+'반');
  if (!db.prepare('SELECT 1 FROM school_rooms WHERE room=?').get(room))
    reject(400,'학년·학급 설정에 없는 반입니다. 학급 구성을 먼저 확인하세요.');
  return room;
}

function checkSeat(db,id,room,number,reject,prefix='') {
  if(!number) return;
  const other=db.prepare(`SELECT a.id,a.name FROM memberships m JOIN accounts a ON a.id=m.account
    JOIN student_profiles p ON p.account=m.account
    WHERE m.room=? AND p.number=? AND m.account!=? AND a.role='student' AND m.account NOT IN (SELECT student FROM graduates)`).get(room,number,id);
  if(other) reject(409,prefix+room+' '+number+'번은 '+other.name+' ('+other.id+') 학생이 사용 중입니다.');
}

function roles(db,id) {
  const result = {home:[],lead:[]};
  for (const row of db.prepare('SELECT kind,scope FROM staff_roles WHERE teacher=? ORDER BY kind,scope').all(id))
    result[row.kind].push(row.kind==='home'?row.scope:Number(row.scope));
  return result;
}

function yearSpan(db) {
  const year = db.prepare('SELECT year FROM school_settings').get().year;
  return [year+'-03-01',(year+1)+'-03-01'];
}

module.exports = {migrateSchool,writeRooms,structure,checkRoom,checkSeat,roles,yearSpan};

