"""Bounded local parser. No extraction to disk, macros, links, or formula evaluation."""
import io,json,posixpath,re,resource,sys,unicodedata,zipfile
import xml.etree.ElementTree as ET
from collections import defaultdict

def check(ok,msg='엑셀 형식을 확인하세요. 원본 XLSX 파일을 선택하세요.'):
    if not ok: raise ValueError(msg)

def compact(s):
    return ''.join(unicodedata.normalize('NFKC',s).split())

def number(s):
    check(re.fullmatch(r'\d{1,4}(?:\.0+)?',s),'학년·반·번호에 숫자가 아닌 값이 있습니다.')
    return int(s.split('.')[0])

def archive(blob,limit):
    z=zipfile.ZipFile(io.BytesIO(blob))
    files=z.infolist()
    check(len(files)<=1200 and len(set(z.namelist()))==len(files) and
          sum(f.file_size for f in files)<=limit and all(not f.flag_bits&1 for f in files),
          '압축 크기, 파일 수, 암호 설정을 확인하세요.')
    return z

def xml(z,name):
    b=z.read(name)
    check(len(b)<=8388608 and b'<!' not in b and b'\0' not in b)
    return ET.fromstring(b)

def read_grid(blob):
    with archive(blob,24*1024**2) as z:
        def text(node):
            return ''.join(t.text or '' for t in node.iterfind('.//{*}t')).strip()
        ss=[text(node) for node in xml(z,'xl/sharedStrings.xml')] if 'xl/sharedStrings.xml' in z.namelist() else []
        sheet=xml(z,'xl/workbook.xml').find('.//{*}sheet')
        check(sheet is not None)
        rel=next(v for k,v in sheet.attrib.items() if k.endswith('}id'))
        path=next(el.get('Target') for el in xml(z,'xl/_rels/workbook.xml.rels') if el.get('Id')==rel)
        path=posixpath.normpath(posixpath.join('xl',path)).lstrip('/')
        check(path.startswith('xl/worksheets/'))
        root=xml(z,path)
        grid=defaultdict(dict)
        for cell in root.iterfind('.//{*}sheetData/{*}row/{*}c'):
            ref=cell.get('r','')
            m=re.fullmatch(r'([A-Z]{1,3})([1-9]\d{0,6})',ref)
            check(m)
            col=0
            for a in m[1]:col=26*col+ord(a)-64
            v=cell.findtext('{*}v','')
            if cell.get('t')=='inlineStr':v=text(cell)
            elif cell.get('t')=='s':v=ss[int(v)]
            if not v:continue
            check(len(v)<=500 and col<=512 and int(m[2])<=5000)
            grid[int(m[2])][col]=v.strip()
        return grid

def schedule(blob):
    grid=read_grid(blob)
    title=compact(' '.join(s for r in range(1,4) for s in grid[r].values()))
    year=re.search(r'(20\d\d|21\d\d)학년도',title)
    term=re.search(r'([12])학기',title)
    check(year and term,'시간표 상단에 학년도와 학기가 있어야 합니다.')
    header=next((r for r in range(1,11) if any(compact(v)=='학반' for v in grid[r].values())),None)
    check(header,'전체 학반 시간표의 학반 행을 찾지 못했습니다.')
    cols={}
    for c,v in grid[header].items():
        m=re.fullmatch(r'(\d{1,2})-(\d{1,2})',compact(v))
        if m:cols[c]=(int(m[1]),int(m[2]))
    check(cols and len(set(cols.values()))==len(cols),'시간표 학반 열을 확인하세요.')
    before={g:min(c for c,(k,_) in cols.items() if k==g)-1 for g,_ in cols.values()}
    found=defaultdict(list)
    periods=set()
    day=''
    for r in sorted(grid):
        if r<=header:continue
        row=grid[r]
        if re.fullmatch('[월화수목금토일](요일)?',row.get(1,'')):day=row[1][0]
        if not day or not re.fullmatch(r'\d{1,2}(?:\.0+)?',row.get(2,'')):continue
        slot=day+str(number(row[2]))
        check(slot not in periods and 1<=number(row[2])<=20,'시간표에 동일하거나 잘못된 교시가 있습니다.')
        periods.add(slot)
        for c,(g,room) in cols.items():
            band=compact(row.get(before[g],'')).upper() if before[g]>2 and before[g] not in cols else ''
            subject=row.get(c,'')
            if not band and compact(subject) in ('','창체','창의적체험활동','공강','자습','점심','종례','조회','-'):continue
            check(1<=g<=12 and 1<=room<=99 and len(subject)<=80 and len(band)<=20,'학반·과목명·그룹 기호를 확인하세요.')
            found[g,band,room].append((slot,subject,grid[r+1].get(c,'')))
    check(found,'시간표에서 과목과 교시를 찾지 못했습니다.')
    return int(year[1]),int(term[1]),found

def members(blob,filename):
    table=read_grid(blob)
    head={compact(v):k for k,v in table[1].items()}
    if '성명' not in head and '이름' in head:head['성명']=head['이름']
    required=['학년도','학년','반','번호','성명']
    check(all(k in head for k in required),'분반 엑셀의 첫 행에는 학년도·학년·반·번호·성명이 필요합니다.')
    entries=[];yr=grade=None
    for r in sorted(table):
        if r<=1:continue
        y,g,c,no,nm=[table[r].get(head[k],'') for k in required]
        if not(c or no or nm):continue
        check(nm and len(nm)<=60 and c and no,f'{r}행의 반·번호·이름을 확인하세요.')
        try:y,g,c,no=map(number,(y,g,c,no))
        except ValueError as e:raise ValueError(f'{r}행의 학년도·학년·반·번호를 숫자로 입력하세요.') from e
        check(1<=g<=12 and 1<=c<=99 and 1<=no<=99 and (not entries or (yr,grade)==(y,g)),f'{r}행의 학년도·학년·반·번호를 확인하세요. 한 파일에는 한 학년만 넣어 주세요.')
        yr,grade=y,g
        entries.append([c,no,nm])
    check(0<len(entries)<=500,'분반당 학생 수는 1~500명입니다.')
    m=re.fullmatch(r'(.+?)([A-Za-z])(\d{0,2})(?:_(\d{1,2}))?',filename)
    check(m and len(filename)<=100,'분반 파일명 예시를 확인하세요. 과목명A1_7.xlsx 또는 과목명B_3.xlsx')
    return yr,grade,m[1].strip(),m[2].upper(),m[3],int(m[4] or 0),entries

def parse(files):
    year,term,slots=schedule(files[0])
    sections=[];duplicates=0;total=0
    for bundle,archive_blob in enumerate(files[1:],1):
        with archive(archive_blob,32*1024**2) as z:
            count=0
            for f in z.infolist():
                if f.is_dir():continue
                path=f.filename
                if not f.flag_bits&2048:
                    try:path=path.encode('cp437').decode('cp949')
                    except UnicodeError:pass
                file=unicodedata.normalize('NFC',path.replace('\\','/').split('/')[-1])
                if '__MACOSX/' in path or file.startswith(('~$','.')) or not file.lower().endswith('.xlsx'):continue
                check(f.file_size<=4194304 and len(sections)<400,'분반 파일 개수 또는 용량을 확인하세요.')
                # Identify the offending workbook and row without quoting student cells.
                label=f'분반 ZIP {bundle} · {file[:110]}'
                try:
                    y,g,subject,b,d,room,students=members(z.read(f),file[:-5])
                    check(year==y,'시간표와 반편성 파일의 학년도가 다릅니다.')
                except ValueError as e:
                    raise ValueError(f'{label} · {e}') from e
                except (KeyError,StopIteration,IndexError,zipfile.BadZipFile,ET.ParseError) as e:
                    raise ValueError(f'{label} · 첫 시트와 파일 형식을 확인하세요.') from e
                count+=1;total+=len(students)
                check(total<=60000,'수강 명단은 한 번에 60,000건까지 읽습니다.')
                sections.append((g,subject,b,d,room,students))
            check(count,f'ZIP {bundle}에서 읽을 수 있는 분반 XLSX가 없습니다.')
    # A missing room suffix can be a second export of the identical class.
    seen=set();out=[]
    for g,sub,b,d,room,rows in sorted(sections,key=lambda s:(s[0],s[2],not s[4],s[4],s[1])):
        key=(g,compact(sub),b,d,tuple(sorted(map(tuple,rows))))
        if (key,room) in seen or (not room and any(k==key for k,_ in seen)):
            duplicates+=1;continue
        seen.add((key,room))
        hits=slots.get((g,b,room),[])
        actual=sorted({x[1] for x in hits})
        teachers=sorted({x[2] for x in hits})
        abbrev={'역학과에너지':'역학','물질과에너지':'물질','세포와물질대사':'세포',
                '영화감상과비평':'영화','심화영어I':'영어','수학과제탐구':'수학','지역이해':'지역'}
        def matches(value):
            s=compact(sub);v=compact(value)
            if v in (s,s+b+d) or (d and v==s+d):return True
            if d and s in abbrev and v==abbrev[s]+b+d:return True
            # Only accept a numbered parallel class at its own timetable column.
            return not d and re.fullmatch(re.escape(s)+r'\d{1,2}',v) is not None
        ok=bool(hits) and len(actual)==1 and matches(actual[0]) and len(teachers)==1 and teachers[0]
        out.append(dict(grade=g,subject=sub,code=b+d,location=f'{g}-{room}' if room else '',
                        slots=' '.join(x[0] for x in hits),rawTeacher=' / '.join(teachers),
                        rawSubject=' / '.join(actual),matched=bool(ok),rows=rows))
    # Grouped cells belong to the enrollment file. Never infer a group
    # roster from a room number, even when the user omits the ZIP.
    claimed={(g,b,r) for g,_,b,_,r,_ in sections if r}
    bands={(g,b) for g,b,_ in claimed}
    skipped=defaultdict(set)
    homes={}
    for (g,b,room),hits in slots.items():
        if (g,b,room) in claimed:continue
        for slot,subject,teacher in hits:
            if compact(subject) in ('','창체','창의적체험활동','공강','자습','점심','종례','조회','-'):continue
            if b and (g,b) not in bands:
                skipped[g,b].add(room)
                continue
            # Some groups run only in part of a grade. Such rooms always
            # require explicit review before including any home students.
            loc=f'{g}-{room}'
            key=(g,room,compact(subject))
            row=homes.setdefault(key,dict(grade=g,subject=subject,code='원반'+loc,location=loc,
                homeRoom=room,rows=[],rawSubject=subject,teachers=set(),times=[],groups=set()))
            row['teachers'].add(teacher)
            row['times'].append(slot)
            if b:row['groups'].add(b)
    for row in homes.values():
        teachers=sorted(row.pop('teachers'))
        row.update(rawTeacher=' / '.join(teachers),matched=len(teachers)==1 and bool(teachers[0]),
                   slots=' '.join(row.pop('times')),groups=sorted(row['groups']))
        out.append(row)
    check(out or not skipped,'시간표에 이동수업만 있습니다. 분반 ZIP을 시간표와 함께 올리세요.')
    check(len(out)<=2000,'한 학기 수업반은 2,000개까지 등록할 수 있습니다.')
    return dict(year=year,term=term,classes=out,duplicates=duplicates,
                skipped=[dict(grade=g,band=b,count=len(rooms)) for (g,b),rooms in sorted(skipped.items())])

if __name__=='__main__':
    resource.setrlimit(resource.RLIMIT_AS,(384*1024**2,384*1024**2))
    resource.setrlimit(resource.RLIMIT_CPU,(12,12))
    try:
        files=[]
        while (size:=sys.stdin.buffer.read(4)):
            n=int.from_bytes(size,'big');check(0<n<=8388608 and len(files)<13)
            files.append(sys.stdin.buffer.read(n))
        check(len(files)>=1)
        print(json.dumps(parse(files),ensure_ascii=False))
    except ValueError as e:
        print(json.dumps({'error':str(e) if str(e).startswith(('학','시','분','반','압','한','수','전','엑','ZIP')) else '파일의 숫자와 표 형식을 확인하세요.'}))
    except Exception:
        print(json.dumps({'error':'파일을 읽지 못했습니다. 잠금 없는 학반 시간표 XLSX와 반편성 ZIP을 확인하세요.'}))
