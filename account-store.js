const { migrateSchool, checkRoom } = require('./school-store');
const {appDatabase}=require('./storage');
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const fs = require('node:fs');
const path = require('node:path');

const derive = promisify(crypto.scrypt);
const managedRoles = ['student', 'teacher'];
const dataDirectory = () => process.env.RECORDBOOK_DATA_DIR || path.join(__dirname, 'data');
const firstLoginFile = () => path.join(dataDirectory(), 'admin-first-login.txt');

function reject(status, message) {
  throw Object.assign(new Error(message), { status });
}

function field(value, max, required = true) {
  if (typeof value !== 'string' || value.trim().length > max || (required && !value.trim())) {
    reject(400, '입력 항목과 글자 수를 확인해 주세요.');
  }
  return value.trim();
}

function openDatabase(dir=dataDirectory()) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'journal.sqlite');
  const db = appDatabase(file);
  db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL');
  // SQLite table CHECK constraints require a rebuild. Keep dependent rows and
  // their foreign keys intact and validate them before committing the migration.
  db.exec('PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE');
  try {
    const { user_version: version } = db.prepare('PRAGMA user_version').get();
    if (version > 19) throw new Error('현재 서버보다 새로운 DB 형식입니다.');
    if (version === 0) {
      db.exec(`CREATE TABLE accounts_next (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('student','teacher','admin')),
        hash TEXT NOT NULL, must_change_password INTEGER NOT NULL DEFAULT 0 CHECK(must_change_password IN (0,1))
      )`);
      if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='accounts'").get()) {
        db.exec('INSERT INTO accounts_next(id,name,role,hash) SELECT id,name,role,hash FROM accounts; DROP TABLE accounts');
      }
      db.exec(`ALTER TABLE accounts_next RENAME TO accounts;
        CREATE TABLE IF NOT EXISTS memberships (
          account TEXT REFERENCES accounts, room TEXT NOT NULL, PRIMARY KEY(account,room)
        );
        CREATE TABLE IF NOT EXISTS sessions (
          digest TEXT PRIMARY KEY, account TEXT REFERENCES accounts, expires INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS activities (
          id TEXT PRIMARY KEY, owner TEXT REFERENCES accounts, room TEXT NOT NULL,
          title TEXT NOT NULL, category TEXT NOT NULL, day TEXT NOT NULL, guide TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS records (
          activity TEXT REFERENCES activities, student TEXT REFERENCES accounts, version INTEGER NOT NULL,
          status TEXT NOT NULL CHECK(status IN ('draft','submitted','returned','approved')),
          doing TEXT NOT NULL, learning TEXT NOT NULL, next TEXT NOT NULL, feedback TEXT NOT NULL,
          reviewer TEXT REFERENCES accounts, updated TEXT NOT NULL, PRIMARY KEY(activity,student)
        );
        PRAGMA user_version=1`);
      if (db.prepare('PRAGMA foreign_key_check').get()) throw new Error('기존 기록의 계정 연결을 확인해 주세요.');
    }
    if (version < 2) {
      db.exec(`CREATE TABLE student_profiles (
        account TEXT PRIMARY KEY REFERENCES accounts(id), number INTEGER CHECK(number BETWEEN 1 AND 999), phone TEXT NOT NULL DEFAULT ''
      );
      UPDATE accounts SET name='학교 관리자' WHERE id='admin' AND role='admin' AND name='기본 관리자';
      PRAGMA user_version=2`);
    }
    if (version < 3) {
      db.exec(`CREATE TABLE teacher_subjects (
        account TEXT NOT NULL REFERENCES accounts(id), subject TEXT NOT NULL, PRIMARY KEY(account,subject)
      );
      ALTER TABLE activities ADD COLUMN subject TEXT NOT NULL DEFAULT '';
      PRAGMA user_version=3`);
    }
    if (version < 4) {
      db.exec(`CREATE TABLE assignment_files (
        id TEXT PRIMARY KEY, activity TEXT NOT NULL REFERENCES activities(id), student TEXT NOT NULL REFERENCES accounts(id),
        name TEXT NOT NULL, size INTEGER NOT NULL CHECK(size>0), media_type TEXT NOT NULL,
        received INTEGER NOT NULL DEFAULT 0 CHECK(received BETWEEN 0 AND size), sha256 TEXT,
        linked INTEGER NOT NULL DEFAULT 0 CHECK(linked IN (0,1)), touched INTEGER NOT NULL
      );
      CREATE TABLE assignment_chunks (
        file TEXT NOT NULL REFERENCES assignment_files(id) ON DELETE CASCADE,
        offset INTEGER NOT NULL, content BLOB NOT NULL, PRIMARY KEY(file,offset)
      ) WITHOUT ROWID;
      CREATE INDEX assignment_record ON assignment_files(activity,student,linked);
      CREATE INDEX assignment_pending ON assignment_files(student,touched) WHERE linked=0;
      PRAGMA user_version=4`);
    }
    if (version < 5) migrateSchool(db);
    if (version < 6) db.exec(`CREATE TABLE report_forms (
      activity TEXT PRIMARY KEY REFERENCES program_steps(activity), questions TEXT NOT NULL);
      CREATE TABLE report_answers (
        activity TEXT NOT NULL REFERENCES report_forms(activity), student TEXT NOT NULL, answers TEXT NOT NULL,
        PRIMARY KEY(activity,student), FOREIGN KEY(activity,student) REFERENCES records(activity,student)
      );
      PRAGMA user_version=6;`);
    if (version < 7) db.exec(`CREATE TABLE section_history (
        student TEXT NOT NULL REFERENCES accounts(id), area TEXT NOT NULL, version INTEGER NOT NULL,
        body TEXT NOT NULL, editor TEXT NOT NULL REFERENCES accounts(id), updated TEXT NOT NULL,
        PRIMARY KEY(student,area,version)
      );
      CREATE TABLE student_area_choices (
        student TEXT NOT NULL REFERENCES accounts(id), entry TEXT NOT NULL, area TEXT NOT NULL,
        editor TEXT NOT NULL REFERENCES accounts(id), updated TEXT NOT NULL,
        PRIMARY KEY(student,entry)
      );
      PRAGMA user_version=7;`);
    if (version < 8) db.exec(`CREATE TABLE trashed_programs (
        id TEXT PRIMARY KEY REFERENCES programs(id), removed TEXT NOT NULL
      );
      CREATE TABLE trashed_classwork (
        id TEXT PRIMARY KEY REFERENCES activities(id), removed TEXT NOT NULL
      );
      CREATE VIEW active_programs AS SELECT * FROM programs WHERE id NOT IN (SELECT id FROM trashed_programs);
      CREATE VIEW active_activities AS SELECT a.* FROM activities a
        WHERE a.id NOT IN (SELECT id FROM trashed_classwork)
        AND NOT EXISTS (SELECT 1 FROM program_steps s JOIN trashed_programs t ON t.id=s.program WHERE s.activity=a.id);
      CREATE TABLE planner_preferences (
        account TEXT PRIMARY KEY REFERENCES accounts(id), hide_done INTEGER NOT NULL CHECK(hide_done IN (0,1))
      );
      CREATE TABLE notification_reads (
        account TEXT NOT NULL REFERENCES accounts(id), activity TEXT NOT NULL REFERENCES activities(id),
        token TEXT NOT NULL, PRIMARY KEY(account,activity)
      ) WITHOUT ROWID;
      CREATE TABLE recruitments (
        program TEXT PRIMARY KEY REFERENCES programs(id), started TEXT NOT NULL DEFAULT '',
        revision INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE candidates (
        program TEXT NOT NULL, student TEXT NOT NULL, PRIMARY KEY(program,student),
        FOREIGN KEY(program,student) REFERENCES participants(program,student) ON DELETE CASCADE
      ) WITHOUT ROWID;
      -- Keep any program with saved work running. In an unused recruitment,
      -- carry the former choices over as provisional candidates, never as access.
      INSERT INTO recruitments(program,started)
        SELECT p.id,CASE WHEN EXISTS(SELECT 1 FROM program_steps s WHERE s.program=p.id AND
          (EXISTS(SELECT 1 FROM records r WHERE r.activity=s.activity) OR
           EXISTS(SELECT 1 FROM assignment_files f WHERE f.activity=s.activity)))
          THEN p.created ELSE '' END FROM programs p WHERE p.mode!='direct';
      INSERT INTO candidates SELECT m.program,m.student FROM participants m
        JOIN recruitments q ON q.program=m.program WHERE q.started='' AND m.state='accepted';
      UPDATE participants SET state='pending' WHERE state='accepted' AND program IN
        (SELECT program FROM recruitments WHERE started='');
      UPDATE participants SET state='rejected' WHERE state='pending' AND program IN
        (SELECT program FROM recruitments WHERE started!='');
      PRAGMA user_version=8;`);
    if (version < 9) require('./placement-schema')(db);
    if (version < 10) db.exec(`
      CREATE TABLE IF NOT EXISTS final_file_rules (
        activity TEXT PRIMARY KEY REFERENCES program_steps(activity),
        mode TEXT NOT NULL CHECK(mode IN ('none','required'))
      );
      CREATE VIEW IF NOT EXISTS submission_steps AS
        SELECT s.*, CASE WHEN EXISTS (
          SELECT 1 FROM program_steps next WHERE next.program=s.program AND next.position>s.position
        ) THEN 'progress' ELSE coalesce(f.mode,'optional') END AS fileMode
        FROM program_steps s LEFT JOIN final_file_rules f ON f.activity=s.activity;
      PRAGMA user_version=10;`);
    if (version < 11) require('./access-control').migrate(db);
    if (version < 12) require('./year-cycle').migrate(db);
    if (version < 13) require('./courses').migrate(db);
    if (version < 14) require('./ai-usage').migrate(db);
    if (version < 15) require('./timetable').migrate(db);
    if (version < 16) require('./work-copy').migrate(db);
    if (version < 17) require('./school-duty').migrate(db);
    if (version < 18) require('./school-duty').continuity(db);
    if (version < 19) db.exec(`
      CREATE TABLE IF NOT EXISTS request_history (
        activity TEXT NOT NULL, student TEXT NOT NULL, version INTEGER NOT NULL,
        body TEXT NOT NULL, PRIMARY KEY(activity,student,version),
        FOREIGN KEY(activity,student) REFERENCES records(activity,student) ON DELETE CASCADE
      ) WITHOUT ROWID;
      -- Never infer that a historical final evaluation was a correction.
      INSERT OR IGNORE INTO request_history SELECT activity,student,version,feedback
        FROM records WHERE status!='approved' AND feedback!='';
      PRAGMA user_version=19;`);
    db.exec('COMMIT; PRAGMA foreign_keys=ON');
    return db;
  } catch (error) {
    if (db.inTransaction) db.exec('ROLLBACK');
    db.close();
    throw error;
  }
}

function normalizeRooms(role, values) {
  if (!Array.isArray(values)) reject(400, '담당 반을 입력해 주세요.');
  const rooms = [...new Set(values.map(room => field(room, 80)))].sort();
  if (role === 'student' && rooms.length !== 1) {
    reject(400, '학생은 한 반을 지정해 주세요.');
  }
  if (rooms.some(room => /[\r\n\x00]/.test(room))) reject(400, '각 반 이름을 한 줄로 입력해 주세요.');
  return rooms;
}

function normalizeSubjects(values) {
  if (!Array.isArray(values)) reject(400, '담당 교과목 목록을 확인해 주세요.');
  const subjects = values.map(value => {
    if (typeof value !== 'string' || !value.trim() || value.trim().length > 80 || /[\x00-\x1f|]/.test(value))
      reject(400, '각 교과목 이름을 1~80자로 입력하고 여러 과목은 | 로 구분해 주세요.');
    return value.trim();
  });
  return [...new Set(subjects)].sort();
}

function subjectsOf(db, id) {
  return db.prepare('SELECT subject FROM teacher_subjects WHERE account=? ORDER BY subject').all(id).map(row => row.subject);
}

function writeSubjects(db, id, subjects) {
  db.prepare('DELETE FROM teacher_subjects WHERE account=?').run(id);
  const insert = db.prepare('INSERT INTO teacher_subjects(account,subject) VALUES (?,?)');
  for (const subject of subjects) insert.run(id, subject);
}

async function passwordHash(password) {
  if (typeof password !== 'string' || password.length < 8 || password.length > 256) reject(400, '비밀번호는 8~256자로 입력해 주세요.');
  const salt = crypto.randomBytes(16).toString('hex');
  return salt + ':' + (await derive(password, salt, 64)).toString('hex');
}

async function matchesPassword(password, stored) {
  const [salt, hash] = stored.split(':');
  return crypto.timingSafeEqual(await derive(password, salt, 64), Buffer.from(hash, 'hex'));
}

function writeRooms(db, id, rooms) {
  db.prepare('DELETE FROM memberships WHERE account=?').run(id);
  const assign = db.prepare('INSERT INTO memberships VALUES (?,?)');
  for (const room of new Set(rooms.map(value=>checkRoom(db,value,reject)))) assign.run(id,room);
}

function writeProfile(db, id, profile) {
  const number = String(profile.number ?? '').trim();
  const phone = field(profile.phone ?? '', 30, false);
  if (number && (!/^\d{1,3}$/.test(number) || !Number(number))) reject(400, '번호는 1~999로 입력해 주세요.');
  if (phone && (!/^[+\d][\d ()-]{2,29}$/.test(phone) || phone.replace(/\D/g, '').length < 7)) reject(400, '연락처를 확인해 주세요.');
  db.prepare(`INSERT INTO student_profiles(account,number,phone) VALUES (?,?,?) ON CONFLICT(account)
    DO UPDATE SET number=excluded.number,phone=excluded.phone`).run(id, number ? Number(number) : null, phone);
}

async function addAccount(db, id, name, role, rooms, password, temporary = false, profile, subjects = [], recheck) {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(id)) reject(400, '아이디는 영문·숫자로 시작하는 1~64자로 입력해 주세요.');
  if (!managedRoles.includes(role)) reject(400, '교사 또는 학생을 선택해 주세요.');
  name = field(name, 80);
  rooms = normalizeRooms(role, rooms);
  if (role === 'teacher') subjects = normalizeSubjects(subjects);
  const hash = await passwordHash(password);
  db.exec('BEGIN IMMEDIATE');
  try {
    recheck?.();
    if (db.prepare('SELECT 1 FROM accounts WHERE id=?').get(id)) reject(409, '이미 사용 중인 아이디입니다.');
    db.prepare('INSERT INTO accounts(id,name,role,hash,must_change_password) VALUES (?,?,?,?,?)').run(id, name, role, hash, Number(temporary));
    writeRooms(db, id, rooms);
    if (role === 'teacher' && subjects.length) writeSubjects(db, id, subjects);
    if (role === 'student' && profile) {
      writeProfile(db, id, profile);
      require('./school-store').checkSeat(db,id,checkRoom(db,rooms[0],reject),Number(profile.number),reject);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

async function initializeAdmin(db) {
  const password = crypto.randomBytes(24).toString('base64url');
  const hash = await passwordHash(password);
  let createdFile = false;
  db.exec('BEGIN IMMEDIATE');
  try {
    if (db.prepare("SELECT 1 FROM accounts WHERE id='admin' OR role='admin'").get()) reject(409, '관리자 또는 admin 아이디가 이미 등록되어 있습니다.');
    db.prepare("INSERT INTO accounts(id,name,role,hash,must_change_password) VALUES ('admin','학교 관리자','admin',?,1)").run(hash);
    const fd = fs.openSync(firstLoginFile(), 'wx', 0o600);
    createdFile = true;
    try {
      fs.writeFileSync(fd, password + '\n');
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    if (createdFile) fs.unlinkSync(firstLoginFile());
    throw error;
  }
}

function managedAccounts(db) {
  const accounts = new Map();
  const rows = db.prepare(`SELECT a.id,a.name,a.role,m.room,p.number,EXISTS(SELECT 1 FROM account_holds WHERE account=a.id) AS paused FROM accounts a LEFT JOIN memberships m ON m.account=a.id
    LEFT JOIN student_profiles p ON p.account=a.id
    WHERE a.role IN ('student','teacher') AND a.id NOT IN (SELECT student FROM graduates) ORDER BY a.name,a.id,m.room`).all();
  for (const {id,name,role,room,number,paused} of rows) {
    if (!accounts.has(id)) accounts.set(id, { id, name, role, rooms: [] });
    if (room != null) accounts.get(id).rooms.push(room);
    if (paused) accounts.get(id).paused=true;
    if (role === 'student') accounts.get(id).number=number;
  }
  for (const account of accounts.values()) if (account.role === 'teacher') account.subjects = [];
  for (const row of db.prepare('SELECT account,subject FROM teacher_subjects ORDER BY account,subject').all())
    accounts.get(row.account).subjects.push(row.subject);
  return [...accounts.values()];
}

// Caller holds a write transaction, so a second administrator tab cannot
// overwrite a room change made since it last loaded the list.
function changeRooms(db, data) {
  const id = field(data.id, 64);
  const target = db.prepare("SELECT role FROM accounts WHERE id=? AND role IN ('student','teacher') AND id NOT IN (SELECT student FROM graduates)").get(id);
  if (!target) reject(404, '교사 또는 학생 계정을 찾을 수 없습니다.');
  const rooms = normalizeRooms(target.role, data.rooms);
  const current = db.prepare('SELECT room FROM memberships WHERE account=?').all(id).map(row => row.room).sort();
  const expected = data.previousRooms;
  if (!Array.isArray(expected) || expected.some(room => typeof room !== 'string') ||
      current.length !== expected.length || [...expected].sort().some((room,i) => room !== current[i])) {
    reject(409, '담당 반이 변경되었습니다. 새로고침한 뒤 다시 확인해 주세요.');
  }
  if (target.role === 'teacher' && data.subjects !== undefined) {
    const currentSubjects = subjectsOf(db, id);
    if (!Array.isArray(data.previousSubjects) || data.previousSubjects.length !== currentSubjects.length ||
        data.previousSubjects.some((subject, i) => subject !== currentSubjects[i]))
      reject(409, '담당 교과목이 변경되었습니다. 새로고침한 뒤 다시 확인해 주세요.');
    writeSubjects(db, id, normalizeSubjects(data.subjects));
  }
  if (target.role === 'student' && data.profile) {
    const previous = db.prepare('SELECT number,phone FROM student_profiles WHERE account=?').get(id);
    if ((previous?.number ?? null) !== data.previousProfile?.number || (previous?.phone || '') !== data.previousProfile?.phone)
      reject(409, '학생 정보가 변경되었습니다. 새로고침한 뒤 다시 확인해 주세요.');
    writeProfile(db, id, data.profile);
  }
  if (target.role==='student') {
    const seat=db.prepare('SELECT number FROM student_profiles WHERE account=?').get(id)?.number;
    require('./school-store').checkSeat(db,id,checkRoom(db,rooms[0],reject),seat,reject);
  }
  if (data.name!==undefined) {
    const name=field(data.name,80);
    if (!db.prepare('UPDATE accounts SET name=? WHERE id=? AND name=?').run(name,id,data.previousName).changes) reject(409,'이름이 변경되었습니다. 다시 확인하세요.');
    if(name!==data.previousName) require('./access-control').invalidate(db,id);
  }
  const linked=target.role==='teacher'?db.prepare('SELECT room FROM home_links WHERE account=?').pluck().all(id):[];
  writeRooms(db, id, rooms);
  for(const room of linked)if(rooms.map(v=>checkRoom(db,v,reject)).includes(room))
    db.prepare('INSERT INTO home_links VALUES (?,?)').run(id,room);
  if(target.role==='teacher') db.prepare('DELETE FROM class_reviewers WHERE teacher=? AND activity IN (SELECT id FROM activities WHERE room NOT IN (SELECT room FROM memberships WHERE account=?))').run(id,id);

}

async function choosePassword(db, user, tokenDigest, password, currentPassword = null) {
  const first=Number(user.must_change_password);
  const old=db.prepare('SELECT hash FROM accounts WHERE id=? AND must_change_password=?').get(user.id,first);
  if (!old) reject(409,'비밀번호 설정이 변경되었습니다. 다시 로그인해 주세요.');
  if (!first && (typeof currentPassword!=='string'||currentPassword.length>256||!await matchesPassword(currentPassword,old.hash)))
    reject(400,'현재 비밀번호를 확인해 주세요.');
  const hash=await passwordHash(password);
  if (first ? await matchesPassword(password,old.hash) : currentPassword===password)
    reject(400,first?'임시 비밀번호와 다른 비밀번호를 입력해 주세요.':'현재 비밀번호와 다른 비밀번호를 입력해 주세요.');
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = db.prepare(`UPDATE accounts SET hash=?,must_change_password=0 WHERE id=? AND hash=? AND must_change_password=?
      AND EXISTS(SELECT 1 FROM sessions WHERE digest=? AND account=? AND expires>?)`).run(hash, user.id, old.hash, first, tokenDigest, user.id, Date.now());
    if (!result.changes) reject(401, '다시 로그인해 주세요.');
    db.prepare('DELETE FROM year_tickets WHERE account=?').run(user.id);
    db.prepare('DELETE FROM sessions WHERE account=?').run(user.id);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  if (user.role === 'admin' && user.id === 'admin') fs.rmSync(firstLoginFile(), { force: true });
}

module.exports = { normalizeRooms, normalizeSubjects, subjectsOf, writeSubjects, openDatabase, addAccount, managedAccounts, changeRooms, initializeAdmin, firstLoginFile, choosePassword, matchesPassword, passwordHash, reject, field };
