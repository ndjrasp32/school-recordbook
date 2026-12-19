'use strict';
const fs=require('node:fs'),path=require('node:path');
const file=path.join(process.env.RECORDBOOK_DATA_DIR||path.join(__dirname,'data'),'site.json');
const config=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{};
const valid=(s,n)=>typeof s==='string' && s.trim() && s.length<=n && /^[\p{L}\p{N} ·._()-]+$/u.test(s);
const title=valid(config.title,20)?config.title:'학교 활동기록장';
const school=valid(config.school,40)?config.school:'우리 학교';
const logo=typeof config.logo==='string'&&config.logo.length<350000&&/^[A-Za-z0-9+/]+=*$/.test(config.logo)?config.logo:'';
module.exports=Object.freeze({title,school,logo});

