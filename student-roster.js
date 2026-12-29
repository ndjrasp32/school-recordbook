'use strict';

const { checkRoom, checkSeat } = require('./school-store');
const { randomInt } = require('node:crypto');
const { reject, field, passwordHash, normalizeRooms, normalizeSubjects, writeSubjects } = require('./account-store');
const headers = ['학번','이름','학년','반','번호','연락처'];
const teacherHeaders = ['교사아이디','이름','담당반','교과목'];
const maxAccounts = 1000;

function parseCsv(source) {
  if (typeof source !== 'string') reject(400, 'CSV 파일을 선택해 주세요.');
  source = source.replace(/^\uFEFF/, '');
  const rows = [];
  let cells = [], value = '', quoted = false, closed = false, line = 1, start = 1;
  function nextCell() { cells.push(value.trim()); value = ''; closed = false; }
  function nextRow() {
    nextCell();
    if (cells.some(Boolean)) rows.push({ line: start, cells });
    cells = [];
  }
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (quoted) {
      if (ch === '"') {
        if (source[i+1] === '"') { value += '"'; i++; }
        else { quoted = false; closed = true; }
      } else {
        value += ch;
        if (ch === '\n') line++;
      }
    } else if (ch === ',') nextCell();
    else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && source[i+1] === '\n') i++;
      nextRow();
      start = ++line;
    } else if (ch === '"' && !value && !closed) quoted = true;
    else if (closed || ch === '"') reject(400, start + '행의 따옴표 또는 쉼표를 확인해 주세요.');
    else value += ch;
  }
  if (quoted) reject(400, start + '행의 따옴표가 닫히지 않았습니다.');
  nextRow();
  return rows;
}

function rosterRows(source, role) {
  if (!['teacher','student'].includes(role)) reject(400,'교사 또는 학생 명단을 선택해 주세요.');
  const teacher = role === 'teacher';
  const columns = teacher ? teacherHeaders : headers;
  const subject = teacher ? '교사' : '학생';
  const idLabel = teacher ? '교사 아이디' : '학번';
  const [heading, ...rows] = parseCsv(source);
  const labels = heading?.cells.map(value=>value.normalize().replace(/\s/g,'').replace(/^성명$/,'이름').replace(/^교사ID$/i,'교사아이디')) || [];
  if (labels.length !== columns.length || !columns.every(h => labels.includes(h)))
    reject(400, subject + ' 명단 양식의 첫 줄을 확인해 주세요. 필요한 열은 ' + columns.join(', ') + '입니다.');
  if (!rows.length || rows.length > maxAccounts) reject(400, '한 파일에 등록할 수 있는 인원은 1~1,000명입니다.');
  const indices = columns.map(h => labels.indexOf(h));
  const ids = new Set();
  return rows.map(({line, cells}) => {
    const fail = message => reject(400, line + '행 · ' + message);
    if (cells.length !== columns.length) fail('열 수가 양식과 다릅니다.');
    const [id, name, ...details] = indices.map(i => cells[i].normalize());
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(id)) fail(idLabel + ' 값을 확인해 주세요.');
    if (!name || name.length > 80 || /[\x00-\x1f]/.test(name)) fail('이름을 확인해 주세요.');
    if (ids.has(id)) fail('파일 안에 같은 ' + idLabel + ' 값이 두 번 있습니다.');
    ids.add(id);
    if (teacher) {
      const rooms = details[0] ? details[0].split('|') : [];
      try {
        return { line, id, name, rooms: normalizeRooms(role, rooms),
          subjects: normalizeSubjects(details[1] ? details[1].split('|') : []) };
      } catch (error) {
        if (error.status !== 400) throw error;
        fail(error.message);
      }
    }
    const [grade, room, number, phone] = details;
    if (!/^([1-9]|1[0-2])$/.test(grade) || !/^\d{1,2}$/.test(room) || !Number(room) || !/^\d{1,3}$/.test(number) || !Number(number))
      fail('학년(1~12), 반(1~99), 번호(1~999)를 숫자로 입력해 주세요.');
    if (phone && (!/^[+\d][\d ()-]{2,29}$/.test(phone) || phone.replace(/\D/g,'').length < 7)) fail('연락처를 확인하거나 비워 두세요.');
    return { line, id, name, rooms: [Number(grade) + '학년 ' + Number(room) + '반'], number: Number(number), phone };
  });
}

function temporaryPassword() {
  const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  return Array.from({length:8}, () => alphabet[randomInt(alphabet.length)]).join('');
}

// Both preview and commit must resolve the exact same canonical rooms and seats.
function validateRoster(db, csv, role) {
  const rows = rosterRows(csv, role);
  const exists = db.prepare('SELECT 1 FROM accounts WHERE id=?');
  const seats=new Map();
  for (const row of rows) {
    if(exists.get(row.id)) reject(409,row.line+'행 · 이미 등록된 학번 또는 아이디입니다. 명단은 적용되지 않았습니다.');
    row.rooms=[...new Set(row.rooms.map(value=>checkRoom(db,value,(code,msg)=>reject(code,row.line+'행 · '+msg))))];
    if(role==='student') {
      const room=row.rooms[0],seat=room+'/'+row.number;
      if(seats.has(seat)) reject(409,seats.get(seat)+'행과 '+row.line+'행 · '+room+' '+row.number+'번이 중복됩니다.');
      seats.set(seat,row.line);
      checkSeat(db,row.id,room,row.number,reject,row.line+'행 · ');
    }
  }
  return rows;
}

async function importRoster(db, csv, role, recheck) {
  const rows = validateRoster(db, csv, role);
  const issued = new Set();
  for (const row of rows) {
    do { row.password = temporaryPassword(); } while (issued.has(row.password));
    issued.add(row.password);
  }
  // Bound concurrent scrypt memory and acquire the SQLite lock only for the insert.
  for (let i = 0; i < rows.length; i += 3) {
    await Promise.all(rows.slice(i,i+3).map(async row => { row.hash = await passwordHash(row.password); }));
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    recheck?.();
    validateRoster(db, csv, role);
    const account = db.prepare("INSERT INTO accounts(id,name,role,hash,must_change_password) VALUES (?,?,?,?,1)");
    const membership = db.prepare('INSERT INTO memberships(account,room) VALUES (?,?)');
    const profile = db.prepare('INSERT INTO student_profiles(account,number,phone) VALUES (?,?,?)');
    for (const row of rows) {
      account.run(row.id,row.name,role,row.hash);
      for (const room of row.rooms) membership.run(row.id,room);
      if (role === 'student') profile.run(row.id,row.number,row.phone);
      else if (row.subjects.length) writeSubjects(db, row.id, row.subjects);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return rows.map(({id,name,password}) => ({id,name,password}));
}

function importStudents(db, csv, recheck) { return importRoster(db, csv, 'student', recheck); }
function importTeachers(db, csv, recheck) { return importRoster(db, csv, 'teacher', recheck); }

async function resetStudentPassword(db, value, recheck, role='student', actor='admin') {
  const id = field(value, 64);
  const student = db.prepare("SELECT id,name,hash FROM accounts WHERE id=? AND role=? AND id NOT IN (SELECT student FROM graduates) AND id NOT IN (SELECT account FROM account_holds)").get(id,role);
  if (!student || !['student','teacher'].includes(role)) reject(404,'활성 계정을 찾을 수 없습니다.');
  const password = temporaryPassword();
  const hash = await passwordHash(password);
  db.exec('BEGIN IMMEDIATE');
  try {
    recheck?.();
    const changed = db.prepare("UPDATE accounts SET hash=?,must_change_password=1 WHERE id=? AND role=? AND hash=? AND id NOT IN (SELECT student FROM graduates) AND id NOT IN (SELECT account FROM account_holds)").run(hash,id,role,student.hash);
    if (!changed.changes) reject(409,'이 계정의 비밀번호가 이미 변경되었습니다. 다시 확인해 주세요.');
    db.prepare('DELETE FROM year_tickets WHERE account=?').run(id);
    db.prepare('DELETE FROM sessions WHERE account=?').run(id);
    require('./access-control').audit(db,actor,'비밀번호 초기화',id);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  return {id,name:student.name,password};
}

module.exports = { parseCsv, rosterRows, validateRoster, headers, teacherHeaders, importStudents, importTeachers, resetStudentPassword };
