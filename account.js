// Read the password on stdin so that it is never included in a command line.
const { readFileSync } = require('node:fs');
const { openDatabase, addAccount, initializeAdmin, firstLoginFile } = require('./account-store');
async function main() {
  if (process.argv[2] === '--init-admin' && process.argv.length === 3) {
    const db = openDatabase();
    try {
      await initializeAdmin(db);
      console.log('관리자 admin 등록 완료. 최초 로그인 파일', firstLoginFile());
    } finally { db.close(); }
    return;
  }
  const [id, name, role, ...rooms] = process.argv.slice(2);
  if (!rooms.length || process.stdin.isTTY) throw new Error('사용법: 비밀번호를 표준 입력으로 전달하고 계정ID 이름 student|teacher 반 [반 ...]을 지정하세요.');
  const password = readFileSync(0, 'utf8').replace(/\r?\n$/, '');
  const db = openDatabase();
  try {
    await addAccount(db, id, name, role, rooms, password);
    console.log('계정을 등록했습니다.');
  } finally { db.close(); }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
