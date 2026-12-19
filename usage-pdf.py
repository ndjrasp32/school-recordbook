"""Render the same aggregate data as the admin dashboard. No DB or network access."""
import sys
import json
from io import BytesIO
from reportlab.pdfgen.canvas import Canvas
from reportlab.lib.pagesizes import A4
from reportlab.lib.colors import HexColor
from reportlab.pdfbase.pdfmetrics import registerFont, stringWidth
from reportlab.pdfbase.ttfonts import TTFont

data = json.load(sys.stdin)
site = data['siteTitle']
t, year = data['totals'], data['year']
for weight, suffix in [('N', ''), ('B', 'Bold')]:
    registerFont(TTFont(weight, '/usr/share/fonts/truetype/nanum/NanumGothic' + suffix + '.ttf'))
buf = BytesIO()
c = Canvas(buf, pagesize=A4, pageCompression=1)
c.setTitle(f'{site} {year}학년도 사용 현황')
c.setAuthor(site)
W, H = A4
ink, plum, muted, teal, pale, line = '#213348', '#812E50', '#50637A', '#197770', '#F2F5F8', '#D7DFE6'
L, R = 36, W-36

def text(x, y, s, size=10, color=ink, bold=False, align='left', width=None):
    font = 'B' if bold else 'N'
    s = str(s)
    if width:
        size = min(size, size * width / max(1, stringWidth(s, font, size)))
    c.setFont(font, size)
    c.setFillColor(HexColor(color))
    {'left':c.drawString, 'right':c.drawRightString, 'center':c.drawCentredString}[align](x, H-y, s)

def rect(x, y, width, height, color):
    c.setFillColor(HexColor(color))
    c.rect(x,H-y-height,width,height,fill=1,stroke=0)

def num(n):
    return f'{n:,}'

def pct(x,n):
    return f'{x*100/n:.1f}%' if n else '—'

def head(page,title):
    rect(L,32,23,3,plum)
    text(L,53,site+'   /   학교 운영 통계',10,plum,True)
    text(R,53,data['asOf']+' 기준  (한국 시간)',9,muted,align='right')
    text(L,87,title,21,ink,True)
    text(L,108,f'활동 기간   {year}. 3. 1.  –  {year+1}. 2. 말일       |       학교 전체 집계',10,muted)
    rect(L,794,R-L,0.7,line)
    text(L,812,site+'     ·     개인별 기록을 제외한 관리자용 통계',8.5,muted)
    text(R,812,f'{page}   /   2',9,plum,True,'right')

def cells(y,values,header=False,highlight=False,height=21):
    step=(R-L)/len(values)
    if header or highlight:
        rect(L,y,step*len(values),height,pale if header else '#F8EEF2')
    for i,s in enumerate(values):
        text(L+(i+.5)*step,y+height/2+3,s,9 if header else 9.6,plum if highlight else ink,header or highlight,'center',step-6)
    rect(L,y+height,step*len(values),.45,line)

head(1,f'{year}학년도 활동기록장 활용 현황')
metrics = [
    ('제출 학생',num(t['active'])+'명',f"등록 {num(t['students'])}명 중 {pct(t['active'],t['students'])}"),
    ('활용 교사',num(t['staff'])+'명',f"등록 {num(t['teachers'])}명 중 {pct(t['staff'],t['teachers'])}"),
    ('개설 활동',num(t['activities'])+'개',f"참여 연인원 {num(t['participations'])}명"),
    ('제출 보고서',num(t['reports'])+'건',f"확정 {num(t['approved'])}건 · {pct(t['approved'],t['reports'])}")
]
rect(L,127,R-L,83,pale)
for i,(label,value,detail) in enumerate(metrics):
    x=L+11+i*(R-L)/4
    text(x,148,label,10,muted,True)
    text(x,175,value,19,plum,True,width=110)
    text(x,195,detail,8.5,muted,width=110)
text(L,243,'월별 제출 및 확정 보고서',13,ink,True)
text(L,261,'활동일 기준  ·  중간 및 최종 보고 회차별 집계',9,muted)
for i,(label,color) in enumerate([('제출 전체','#DEC0CD'),('그중 확정',plum)]):
    rect(R-133+i*69,236,8,8,color)
    text(R-121+i*69,243,label,9,muted)
for y in [292,325,358,391]:
    rect(L,y,R-L,.6,line)
peak = max(1,max(m['reports'] for m in data['months']))
for i,m in enumerate(data['months']):
    x=L+(i+.5)*(R-L)/12
    for k,col in [('reports','#DEC0CD'),('approved',plum)]:
        height=99*m[k]/peak
        if height:
            rect(x-10,391-height,20,height,col)
    text(x,384-99*m['reports']/peak,num(m['reports']),9,ink,True,'center',38)
    text(x,407,str(m['month'])+'월',8.7,muted,False,'center')
text(L,443,'학생부 영역별 작성률',13,ink,True)
text(R,443,f"총 {num(t['sections'])}영역 저장   ·   세 영역 완료 {num(t['complete'])}명",9.5,muted,align='right')
for i,name in enumerate(['자율활동','진로활동','행동특성 및 종합의견']):
    y=472+26*i
    n=data['areas'][i]
    text(L,y,name,10,ink,True)
    rect(L+115,y-8,278,8,'#E5ECEF')
    if n:
        rect(L+115,y-8,278*n/max(1,t['students']),8,teal)
    text(R,y,num(n)+'명   /   '+pct(n,t['students']),10,teal,True,'right')
text(L,562,'교사 검토와 기록 수합',13,ink,True)
cells(576,['검토 대기','보완 요청','담임 관찰 기록','제출 첨부파일'],True,height=24)
cells(600,[num(t[k])+unit for k,unit in [('submitted','건'),('returned','건'),('observations','건'),('files','개')]],height=28)
text(L,667,'집계 기준',12,ink,True)
for i,s in enumerate([
    '제출 학생은 보고서를 한 건 이상 제출한 학생입니다. 초안은 제외하며 같은 회차의 재제출은 한 건으로 셉니다.',
    '활용 교사는 활동 개설, 검토·수정, 관찰, 학생부 최종 저장 기록에 남은 교사를 중복 없이 셉니다.',
    '참여 연인원은 활동별 참여 확정 인원의 합입니다. 참여 명단이 없는 학급 활동은 제출 인원으로 계산합니다.',
    '활동은 회차 수와 관계없이 한 개로 집계합니다. 학생부 작성률은 전체 등록 학생 대비 영역별 저장 인원입니다.',
    '기준 시점의 저장 상태로 작성했습니다. 분모가 0이면 비율은 — 로 표시합니다.'
]):
    text(L,689+i*18,s,9,muted,width=R-L)
c.showPage()
head(2,f'{year}학년도 세부 집계')
text(L,142,'학년별 활용 현황',13,ink,True)
text(R,142,'현재 소속 학년 기준   ·   단위  명, 건, 영역',9,muted,align='right')
cells(155,['학년','등록 학생','제출 학생','제출 비율','보고서','그중 확정','저장 영역','3영역 완료'],True,height=18)
def grade(g,label):
    return [label,num(g['students']),num(g['active']),pct(g['active'],g['students']),num(g['reports']),num(g['approved']),num(g['sections']),num(g['complete'])]
y=173
for g in data['grades']:
    cells(y,grade(g,str(g['grade'])+'학년' if g['grade'] else '미배정'),height=18)
    y+=18
cells(y,grade(t,'전체'),highlight=True,height=18)
y=max(315,y+51)
text(L,y,'활동 월별 실적',13,ink,True)
text(R,y,'월별 제출 수에는 확정된 보고서도 포함됩니다.',9,muted,align='right')
y+=13
cells(y,['활동 월','개설 활동','제출 보고서','그중 확정','확정률'],True,height=19)
for m in data['months']:
    y+=19
    cells(y,[f"{year+(m['month']<3)}. {m['month']:02}",num(m['activities']),num(m['reports']),num(m['approved']),pct(m['approved'],m['reports'])],height=19)
cells(y+19,['합계',num(t['activities']),num(t['reports']),num(t['approved']),pct(t['approved'],t['reports'])],highlight=True,height=19)
text(L,y+60,'활동일에 따라 분류하므로 실제 제출한 달과 다를 수 있습니다. 미제출·작성 중인 보고서는 포함하지 않습니다.',9,muted,width=R-L)
c.save()
sys.stdout.buffer.write(buf.getvalue())

