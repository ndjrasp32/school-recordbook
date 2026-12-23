"""Two-page A4 report. Only school identity and aggregate counts enter this process."""
import calendar
from decimal import Decimal, ROUND_HALF_UP
import json
import sys
from datetime import datetime
from io import BytesIO
from reportlab.pdfgen.canvas import Canvas
from reportlab.lib.pagesizes import A4
from reportlab.lib.colors import HexColor
from reportlab.pdfbase.pdfmetrics import registerFont, stringWidth
from reportlab.pdfbase.ttfonts import TTFont

data = json.load(sys.stdin)
t, year, school = data['totals'], data['year'], data['school']
coverage, modes, rounds = data['coverage'], data['modes'], data['rounds']
for weight, suffix in [('N', ''), ('B', 'Bold')]:
    registerFont(TTFont(weight, '/usr/share/fonts/truetype/nanum/NanumGothic' + suffix + '.ttf'))

buf = BytesIO()
c = Canvas(buf, pagesize=A4, pageCompression=1)
trial = bool(data.get('trial'))
c.setTitle(('시험용 · ' if trial else '') + f'{school} {year}학년도 활동기록장 활용 현황')
c.setAuthor(school)
c.setCreator(f"{data['title']} v{data['version']}")
# ReportLab otherwise labels the server's local clock as UTC on some installs.
as_of = datetime.strptime(data['asOf'], '%Y-%m-%d %H:%M')
c.setDateFormatter(lambda *_: as_of.strftime("D:%Y%m%d%H%M00+09'00'"))
c.setSubject('시험 공간 통계 · 실적 보고 제외' if trial else '교육청 보고용 학교 전체 사용 통계')
W, H = A4
ink, plum, muted, teal = '#1E3045', '#702B49', '#495D72', '#16695E'
pale, line, white = '#EEF3F6', '#D4DDE4', '#FFFFFF'
L, R = 36, W-36
width = R-L


def text(x, y, s, size=10, color=ink, bold=False, align='left', limit=None):
    font = 'B' if bold else 'N'
    s = str(s)
    if limit:
        size = min(size, size * limit / max(1, stringWidth(s, font, size)))
    c.setFont(font, size)
    c.setFillColor(HexColor(color))
    {'left': c.drawString, 'right': c.drawRightString, 'center': c.drawCentredString}[align](x, H-y, s)


def rect(x, y, w, height, color):
    c.setFillColor(HexColor(color))
    c.rect(x, H-y-height, w, height, fill=1, stroke=0)


def num(n):
    return f'{n:,}'


def pct(n, total):
    if not total:
        return '—'
    # Match the dashboard's one decimal place and omit trailing zeroes.
    value = Decimal.from_float(100*n/total).quantize(Decimal('0.1'), rounding=ROUND_HALF_UP)
    return format(value, 'f').rstrip('0').rstrip('.') + '%'


def head(page, title):
    rect(L, 30, 3, 13, plum)
    text(L+10, 41, school, 11, plum, True, limit=300)
    text(R, 41, data['asOf']+' 기준  ·  한국 시간', 9, muted, align='right')
    text(L, 75, f'{year}학년도 {title}', 20, ink, True, limit=width-112)
    text(R, 74, '시험용 · 실적 보고 제외' if trial else '교육청 보고용', 10, plum, True, 'right')
    last = calendar.monthrange(year+1, 2)[1]
    text(L, 98, f"활동 기간  {year}. 3. 1. – {year+1}. 2. {last}.     |     "
         f"{coverage['grades']}개 학년  ·  {num(coverage['rooms'])}개 학급", 9.5, muted)
    rect(L, 793, width, .7, line)
    text(L, 811, f"{data['title']}   v{data['version']}     ·     학교 전체 집계", 8.5, muted, limit=width-80)
    text(R, 811, f'{page}   /   2', 9, plum, True, 'right')


def section(y, label, note=''):
    text(L, y, label, 13, ink, True)
    if note:
        text(R, y, note, 9.5, muted, align='right', limit=width-175)


def row(y, values, height, kind='body'):
    step = width/len(values)
    if kind != 'body':
        rect(L, y, width, height, pale if kind == 'head' else '#F7EBF0')
    for i, s in enumerate(values):
        text(L+(i+.5)*step, y+height/2+3, s, 9 if kind == 'head' else 9.5,
             plum if kind == 'total' else ink, kind != 'body', 'center', step-7)
    rect(L, y+height, width, .45, line)
    return y+height


head(1, '활동기록장 활용 현황')
metrics = [
    ('등록 학생', num(t['students'])+'명', f"제출 {num(t['active'])}명  ·  {pct(t['active'], t['students'])}"),
    ('등록 교사', num(t['teachers'])+'명', f"활용 {num(t['staff'])}명  ·  {pct(t['staff'], t['teachers'])}"),
    ('개설 활동', num(t['activities'])+'개', f"개설 교사 {num(t['organizers'])}명"),
    ('제출 보고서', num(t['reports'])+'건', f"검토 대기 {num(t['submitted'])}건")
]
rect(L, 116, width, 85, plum)
for i, (label, value, detail) in enumerate(metrics):
    x = L+i*width/4
    if i:
        rect(x, 130, .6, 57, '#A67588')
    text(x+13, 137, label, 10, white, True)
    text(x+13, 165, value, 19, white, True, limit=width/4-24)
    text(x+13, 185, detail, 8.8, '#F9EDF2', limit=width/4-22)

section(230, '활동 운영 및 참여', f"참여 실인원 {num(t['participants'])}명    ·    연인원 {num(t['participations'])}명")
row(243, ['교사 직접 등록', '선착순 모집', '신청 후 선발', '학급 활동'], 22, 'head')
row(265, [num(modes[k])+'개' for k in ['direct', 'first', 'select', 'class']], 24)

section(320, '월별 보고서 제출 및 확정')
for i, (label, color) in enumerate([('제출 전체', '#DCC3CD'), ('그중 확정', plum)]):
    rect(R-138+i*74, 312, 8, 8, color)
    text(R-125+i*74, 320, label, 9, muted)
text(L, 338, '활동일 기준  ·  중간 보고와 최종 보고는 회차별로 집계', 9, muted)
for y in (362, 389, 416, 443):
    rect(L, y, width, .5, line)
peak = max(1, max(m['reports'] for m in data['months']))
for i, m in enumerate(data['months']):
    x = L+(i+.5)*width/12
    for key, color in [('reports', '#DCC3CD'), ('approved', plum)]:
        bar = 81*m[key]/peak
        if bar:
            rect(x-10, 443-bar, 20, bar, color)
    text(x, 436-81*m['reports']/peak, num(m['reports']), 9, ink, True, 'center', 38)
    text(x, 459, str(m['month'])+'월', 8.7, muted, False, 'center')
text(L, 482, f"확정 {num(t['approved'])}건  ·  확정률 {pct(t['approved'], t['reports'])}", 10, plum, True, limit=230)
text(R, 482, f"보완 요청 {num(t['returned'])}건   ·   제출 첨부파일 {num(t['files'])}개", 9.5, muted, align='right', limit=255)
rect(L, 500, width, .6, line)

section(528, '학생부 영역별 작성률', f"총 {num(t['sections'])}영역 저장   ·   세 영역 완료 {num(t['complete'])}명")
for i, name in enumerate(['자율활동', '진로활동', '행동특성 및 종합의견']):
    y = 556+25*i
    n = data['areas'][i]
    text(L, y, name, 10, ink, True)
    rect(L+115, y-8, 277, 8, '#E5ECEF')
    if n:
        rect(L+115, y-8, 277*n/max(1, t['students']), 8, teal)
    text(R, y, num(n)+'명   /   '+pct(n, t['students']), 10, teal, True, 'right', width-403)
text(L, 628, '등록 학생 중 각 영역에 내용이 저장된 학생의 비율입니다.', 9, muted)
text(R, 628, f"담임 관찰 기록 {num(t['observations'])}건", 9.5, muted, align='right')

section(662, '교사 배정 및 보고서 수합')
row(676, ['담임 배정 학급', '학년부장 배정', '중간 보고', '최종 보고', '학급 활동 보고'], 23, 'head')
row(699, [f"{num(coverage['withHome'])} / {num(coverage['rooms'])}",
          f"{coverage['withLead']} / {coverage['grades']}"] +
    [num(rounds[k])+'건' for k in ['progress', 'final', 'class']], 26)
text(L, 748, '담임과 학년부장은 사용 가능한 계정이 배정된 학급과 학년을 셉니다. 공동 담당은 한 번만 셉니다.', 9, muted, limit=width)
text(L, 768, '이 보고서는 개인별 명단과 보고서 원문을 제외한 집계 자료입니다. 학년별·월별 세부 수치는 2쪽에 있습니다.', 9, muted, limit=width)
c.showPage()

head(2, '학년별·월별 세부 실적')
section(132, '학년별 활용 현황', '현재 소속 학년 기준   ·   단위  명, 건, 영역')


def grade(g, label):
    return [label, num(g['students']), num(g['active']), pct(g['active'], g['students']),
            num(g['reports']), num(g['approved']), num(g['sections']), num(g['complete'])]


# Leave room for 12 configured grades plus students without a current class.
grade_height = min(23, 225/(len(data['grades'])+2))
y = row(145, ['학년', '등록 학생', '제출 학생', '제출률', '보고서', '그중 확정', '저장 영역', '3영역 완료'], grade_height, 'head')
for g in data['grades']:
    y = row(y, grade(g, str(g['grade'])+'학년' if g['grade'] else '미배정'), grade_height)
y = row(y, grade(t, '전체'), grade_height, 'total')
y = max(291, y+29)
section(y, '월별 활동 및 보고서', '활동일 기준   ·   단위  개, 건')
month_height = min(22, (650-y-12)/14)
y = row(y+12, ['활동 월', '개설 활동', '제출 보고서', '그중 확정', '확정률'], month_height, 'head')
for m in data['months']:
    y = row(y, [f"{year+(m['month']<3)}. {m['month']:02}", num(m['activities']),
                num(m['reports']), num(m['approved']), pct(m['approved'], m['reports'])], month_height)
y = row(y, ['합계', num(t['activities']), num(t['reports']), num(t['approved']),
            pct(t['approved'], t['reports'])], month_height, 'total')
section(y+27, '집계 기준')
for i, s in enumerate([
    '참여 실인원은 한 번 이상 참여한 학생 수이고, 연인원은 활동별 참여 인원의 합입니다.',
    '참여가 확정된 학생만 셉니다. 별도 명단이 없는 학급 활동은 보고서를 제출한 학생을 참여자로 셉니다.',
    '제출 학생은 한 번 이상 제출한 학생입니다. 같은 회차의 재제출은 한 건으로 세며 작성 중 자료와 휴지통은 제외합니다.',
    '활용 교사는 개설·검토·수정·관찰·학생부 최종 저장 기록에 남은 교사를 중복 없이 셉니다. 로그인 횟수는 제외합니다.',
    '보고서는 활동일에 따라 분류하므로 실제 제출한 달과 다를 수 있습니다. 확정률은 제출 건수 중 확정된 비율입니다.',
    '기준 시점에 저장된 자료를 집계합니다. 분모가 0이면 비율을 대시로 표시합니다.'
]):
    text(L, y+46+i*16, s, 9, muted, limit=width)
c.save()
sys.stdout.buffer.write(buf.getvalue())
