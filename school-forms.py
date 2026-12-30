"""Local, read-only HWP 5 table reader for the annual school roster and duty sheet."""
import sys, json, re, io, zlib, struct, resource, subprocess, unicodedata
from collections import Counter
resource.setrlimit(resource.RLIMIT_AS,(384<<20,384<<20))
resource.setrlimit(resource.RLIMIT_CPU,(10,10))

class FormError(Exception): pass
def check(ok, message='양식의 표 구조를 확인하세요. HWP 5 원본 또는 문자형 업무분장 PDF를 사용하세요.'):
    if not ok: raise FormError(message)

def clean(v):
    return re.sub(r'\s+','',unicodedata.normalize('NFC',v or ''))

def records(doc,key):
    raw=doc.openstream(key).read()
    if doc.compressed:
        decoder=zlib.decompressobj(-15)
        raw=decoder.decompress(raw,12<<20)
        check(decoder.eof and not decoder.unconsumed_tail)
    i=0
    while i<len(raw):
        val=struct.unpack_from('<I',raw,i)[0];i+=4
        size=val>>20
        if size==4095:
            size=struct.unpack_from('<I',raw,i)[0];i+=4
        check(i+size<=len(raw))
        yield val&1023,(val>>10)&1023,raw[i:i+size]
        i+=size

def plain(b):
    i=0;out=bytearray()
    while i<len(b):
        ch=int.from_bytes(b[i:i+2],'little')
        if ch>=32:out.extend(b[i:i+2])
        i+=16 if ch in (1,2,3,4,5,6,7,8,9,11,12,14,15,16,17,18,19,20,21,22,23) else 2
    return out.decode('utf-16le').strip()

def tables(blob):
    try: import olefile
    except ImportError:raise FormError('서버에 HWP 읽기 모듈(python3-olefile)이 필요합니다.')
    with olefile.OleFileIO(io.BytesIO(blob)) as doc:
        header=doc.openstream('FileHeader').read(64)
        check(header.startswith(b'HWP Document File') and header[35]==5 and not(header[36]&6),'암호 또는 배포용 잠금이 없는 HWP 5 파일을 올려 주세요.')
        doc.compressed=header[36]&1
        strike=[bool(struct.unpack_from('<I',b,46)[0]&0x1c0000) for tag,l,b in records(doc,'DocInfo') if tag==21]
        tabs=[];years=set()
        sections=[f for f in doc.listdir() if len(f)==2 and f[0]=='BodyText' and re.fullmatch('Section[0-9]+',f[1])]
        check(0<len(sections)<=12)
        for f in sections:
            cell=None;t=None
            for tag,lev,b in records(doc,f):
                if tag==67 and lev<=1:
                    years.update(map(int,re.findall(r'(20\d\d)\s*학년도',plain(b))))
                if tag==77 and lev==2:
                    R,C=struct.unpack_from('<HH',b,4)
                    check(0<R<=500 and 0<C<=160 and R*C<=20000 and len(tabs)<60)
                    t=[[[] for _ in range(C)] for _ in range(R)];tabs.append(t);cell=None
                if tag==72 and lev==2 and t is not None:
                    cell=None
                    if len(b)>=34:
                        col,row=struct.unpack_from('<HH',b,8)
                        if row<R and col<C:cell=t[row][col]
                if lev==3 and cell is not None:
                    if tag==67 and plain(b):cell.append([plain(b),False])
                    if tag==68 and cell:
                        styles={strike[struct.unpack_from('<I',b,j)[0]] for j in range(4,len(b),8)}
                        if True in styles:cell[-1][1]='mixed' if len(styles)>1 else True
        return tabs,years

def val(cell):
    return clean(''.join(x[0] for x in cell))

def owner_value(cell):
    return '/'.join(clean(name) for name,_ in cell if clean(name))

def owners(value):
    names=re.split(r'[,/，、ㆍ]',value)
    check(all(re.fullmatch(r'[가-힣]{2,12}',n) for n in names) and len(names)==len(set(names)),'담임 성명은 쉼표나 /로 구분하고 같은 이름을 중복 입력하지 마세요.')
    return set(names)

def roster(blob):
    tabs,years=tables(blob)
    choices=[t for t in tabs if len(t)>5 and len(t[0])>1 and any(re.fullmatch(r'\d+학년',val(c)) for c in t[0][1:]) and val(t[1][1]).rstrip('반')=='1']
    check(len(choices)==1,'학생 명단의 학년·반 머리글과 세로 번호표를 확인하세요.')
    t=choices[0];grade=0;cols=[];rows=[];excluded=0;homes={};subs={};counts=[];seat=set()
    for j in range(1,len(t[0])):
        title=val(t[0][j])
        if title:
            grade+=1;check(title==str(grade)+'학년' and grade<=12);counts.append(0)
        check(grade>0)
        counts[-1]+=1;check(counts[-1]<=99 and val(t[1][j]).rstrip('반')==str(counts[-1]))
        cols.append((grade,counts[-1]))
    totals=None;duties_seen=set()
    for line in t[2:]:
        label=re.sub(r'^(\d+)번$',r'\1',val(line[0]))
        if label.isdecimal():
            n=int(label);check(0<n<=999 and n not in seat,f'학생 명단의 {n}번 행이 중복되었거나 범위를 벗어났습니다.');seat.add(n)
            for (g,c),cell in zip(cols,line[1:]):
                name=val(cell)
                if not name:continue
                check(len(cell)==1 and cell[0][1]!='mixed',f'{g}학년 {c}반 {n}번 · 여러 이름 또는 부분 취소선을 확인하세요.')
                if cell[0][1]:excluded+=1;continue
                check(re.fullmatch(r'[가-힣A-Za-z·]{2,40}',name) and name not in ['전출','전입','결번','자퇴','휴학','공란'],f'{g}학년 {c}반 {n}번 · 이름과 특이사항을 확인하세요.')
                rows.append(dict(grade=g,room=c,number=n,name=name))
        elif label in ('담임','부담임'):
            check(label not in duties_seen,f'학생 명단에 {label} 행이 두 번 있습니다.')
            duties_seen.add(label)
            for k,cell in zip(cols,line[1:]):
                check(not any(deleted for _,deleted in cell),f'{k[0]}학년 {k[1]}반 {label} 칸에 취소선이 있습니다.')
                if val(cell):
                    (homes if label=='담임' else subs)[k]=owner_value(cell) if label=='담임' else val(cell)
        elif all(val(c).rstrip('명').isdecimal() for c in line[1:]):
            check(totals is None);totals=[int(val(c).rstrip('명')) for c in line[1:]]
    actual=Counter((s['grade'],s['room']) for s in rows)
    check(totals is not None,'학생 명단 하단에 모든 반의 인원 합계가 필요합니다.')
    for k,total in zip(cols,totals):
        check(actual[k]==total,f'{k[0]}학년 {k[1]}반 · 취소선 제외 후 {actual[k]}명으로 합계 {total}명과 다릅니다.')
    check(0<len(rows)<=3000 and len(homes)==len(cols),'담임 누락 또는 학생 수를 확인하세요.')
    return years,rows,counts,excluded,homes,subs

def duties(blob):
    tabs,years=tables(blob)
    homes={};subs={};leads={};subjects={}
    for t in tabs:
        head=[val(c) for c in t[0]];g=None
        if head==['학년','업무','성명']:
            for row in t[1:]:
                if val(row[0]):g=int(val(row[0]).rstrip('학년'))
                if val(row[1]) in ['팀장','부장','학년부장']:
                    check(g and g not in leads and len(row[2])==1 and not row[2][0][1],'업무분장 학년부장의 학년, 중복과 취소선을 확인하세요.');leads[g]=val(row[2])
        elif head[0]=='학년' and '1반' in head:
            for row in t[1:]:
                if val(row[0]):g=int(val(row[0]).rstrip('학년'))
                duty=val(row[1])
                if duty not in ['담임','부담임']:continue
                for j,h in enumerate(head[2:],2):
                    if val(row[j]):
                        slot=(g,int(h.rstrip('반')));kind=homes if duty=='담임' else subs
                        check(g and slot not in kind and not any(deleted for _,deleted in row[j]),'업무분장 담임·부담임의 학년, 중복과 취소선을 확인하세요.')
                        kind[slot]=owner_value(row[j]) if duty=='담임' else val(row[j])
        elif head[0]=='교과부장':
            for j,title in enumerate(head[1:],1):
                key=re.fullmatch(r'(.+?)\((\d+)명\)',title)
                check(key and sum(len(r[j]) for r in t[1:])==int(key[2]),'교과별 교사 수와 표의 인원이 다릅니다.')
                for row in t[1:]:
                    for line,deleted in row[j]:
                        m=re.fullmatch(r'([가-힣]{2,12})(?:\(([^()]{1,35})\))?',clean(line))
                        check(m and not deleted and m[1] not in subjects,'교과별 명단의 중복 성명과 삭제 표시를 확인하세요.')
                        subjects[m[1]]=m[2] or key[1]
    check(subjects and leads and homes,'업무분장의 학년별 팀장, 담임, 교과별 교사 표가 필요합니다.')
    return years,homes,subs,leads,subjects

def pdf_duties(blob,homes,subs):
    p=subprocess.run(['/usr/bin/pdftotext','-layout','-','-'],input=blob,capture_output=True,timeout=8,check=True,cwd='/')
    lines=p.stdout.decode().splitlines()
    years=set(map(int,re.findall(r'(20\d\d)학년도',clean(''.join(lines[:4])))))
    a=next(i for i,x in enumerate(lines) if '담임' in x and '부담임' in x)
    b=next(i for i,x in enumerate(lines) if i>a and '교과부장' in x)
    plan=[clean(x) for x in lines[a+1:b] if '팀장' in x or '기획' in x]
    grades=sorted(set(k[0] for k in homes));check(len(plan)==2*len(grades))
    leads={}
    for i,g in enumerate(grades):
        for l,group,title,kind in [(plan[2*i],homes,'팀장','담임'),(plan[2*i+1],subs,'기획','부담임')]:
            m=re.fullmatch(title+r'([가-힣]{2,12}?)'+kind+'(.+)',l)
            check(m and m[2]==''.join(group[k] for k in sorted(group) if k[0]==g),'업무분장 PDF와 학생 명단의 담임·부담임이 다릅니다. HWP 원본으로 다시 확인하세요.')
            if title=='팀장':leads[g]=m[1]
    headers=list(re.finditer(r'\S+',lines[b]))[1:]
    check(headers and b+1<len(lines));subjects={}
    expected=list(map(int,re.findall(r'\((\d+)명\)',clean(lines[b+1]))))
    check(len(expected)==len(headers),'업무분장 PDF의 교과별 인원 행을 확인하거나 HWP로 올려 주세요.')
    actual=[0]*len(headers)
    def center(s,pos):return pos
    coords=[center(lines[b],m.start()) for m in headers]
    for line in lines[b+2:]:
        if re.match(r'^\s*4\.',line):break
        for m in re.finditer(r'(?<!\S)[가-힣]{2,5}(?:\([가-힣]+\))?(?=\s|$)|[가-힣]\s+[가-힣]\([가-힣]+\)',line):
            x=center(line,m.start());j=min(range(len(coords)),key=lambda k:abs(coords[k]-x))
            if x<coords[0]-3 or abs(coords[j]-x)>6:continue
            field=clean(m[0]);name=field.split('(')[0]
            # A subject teacher need not have a homeroom duty. Verify each
            # column, not just the grand total, before trusting the alignment.
            check(name not in subjects,'업무분장 PDF에서 교사 이름이 중복됩니다. HWP 명단을 확인하세요.')
            subjects[name]=field.split('(')[1][:-1] if '(' in field else headers[j][0]
            actual[j]+=1
    check(actual==expected,'교과별 인원 검증에 실패했습니다. 업무분장 HWP를 사용하세요.')
    return years,homes,subs,leads,subjects

def parse(student,staff):
    if student:
        years,rows,counts,excluded,home,sub=roster(student)
        dy,h,s,leads,subjects=pdf_duties(staff,home,sub) if staff.startswith(b'%PDF') else duties(staff)
    else:
        check(not staff.startswith(b'%PDF'),'진급과 함께 시작할 때는 담임 배정을 확인할 업무분장 HWP 원본이 필요합니다.')
        dy,h,s,leads,subjects=duties(staff)
        check(len(dy)==1,'업무분장 제목에 새 학년도를 표시하세요.')
        years,rows,excluded,home,sub=dy,[],0,h,s
        check(all(1<=g<=12 and 1<=c<=99 for g,c in h),'업무분장의 학급 범위를 확인하세요.')
        counts=[sum(grade==g for grade,c in h) for g in range(1,max(g for g,c in h)+1)]
        check(all(counts) and set(h)=={(g,c) for g,n in enumerate(counts,1) for c in range(1,n+1)} and set(s)<=set(h),'업무분장의 담임 누락 또는 중복을 확인하세요.')
    check(years|dy,'학생 명단 또는 업무분장 문서의 제목에 학년도를 표시하세요.')
    check(len(years|dy)==1,'두 문서의 학년도가 다르거나 여러 학년도가 적혀 있습니다.')
    for duty,roster_names,staff_names in [('담임',home,h),('부담임',sub,s)]:
        for g,c in sorted(set(roster_names)|set(staff_names)):
            a,b=roster_names.get((g,c)),staff_names.get((g,c))
            same=a==b or (duty=='담임' and a and b and owners(a)==owners(b))
            check(same,f'{g}학년 {c}반 · 두 문서의 {duty} 배정이 다릅니다.')
    check(set(leads)==set(range(1,len(counts)+1)) and len(set(leads.values()))==len(counts),'학년부장 배정을 확인하세요.')
    teams={k:owners(n) for k,n in home.items()}
    check(set().union(*teams.values())|set(sub.values())|set(leads.values())<=set(subjects),'교과별 명단에서 찾을 수 없는 담임 또는 학년부장이 있습니다.')
    teachers=[dict(name=x,subject=v,home=[list(k) for k,team in teams.items() if x in team],lead=[g for g,n in leads.items() if n==x]) for x,v in subjects.items()]
    missing_year='학생 명단' if not years else '업무분장' if not dy else ''
    return dict(year=next(iter(years|dy)),counts=counts,excluded=excluded,students=rows,teachers=teachers,missingYear=missing_year)

if __name__=='__main__':
    try:
        buf=sys.stdin.buffer.read(16*1024*1024+5);n=struct.unpack_from('>I',buf,0)[0]
        check(0<=n<=8*1024*1024 and 0<len(buf)-4-n<=8*1024*1024)
        print(json.dumps(parse(buf[4:4+n],buf[4+n:]),ensure_ascii=False))
    except FormError as e:print(json.dumps(dict(error=str(e))))
    except Exception: print(json.dumps(dict(error='문서를 해석할 수 없습니다. HWP 5 원본과 표 머리글, 셀 병합을 확인하세요.')))
