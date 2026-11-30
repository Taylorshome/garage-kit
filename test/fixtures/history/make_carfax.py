"""Generate a SYNTHETIC CARFAX-style vehicle history report (HTML -> 3-page PDF via headless Chrome) and an .eml
carrying it, for the service-history import tests. Everything is made up: the VIN (valid check digit), the shops,
the owners and the records. No real report or real data.

    cd test/fixtures/history && python3 make_carfax.py      (needs google-chrome or chromium for the PDF)
"""
import base64, email.utils, html, subprocess, os

W = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2]
V = {**{c: i + 1 for i, c in enumerate('ABCDEFGH')}, **{c: i + 1 for i, c in enumerate('JKLMN')}, 'P': 7, 'R': 9, **{c: i + 2 for i, c in enumerate('STUVWXYZ')}}
def vin(base):  # base has '_' at position 9
    s = sum((int(ch) if ch.isdigit() else V[ch]) * W[i] for i, ch in enumerate(base.replace('_', '0')))
    r = s % 11
    return base.replace('_', 'X' if r == 10 else str(r))
VIN = vin('1G2ZH58N_74999901')   # synthetic serial

# (date, odometer or None, source lines, comment lines)
OWNER1 = [
  ('03/14/2007', '12', ['Pinecrest Pontiac Buick GMC', 'Sandy, UT', '801-555-0142'], ['Vehicle sold', 'Title issued or updated', 'First owner reported', 'Registration issued or renewed']),
  ('09/02/2007', '5,104', ['Pinecrest Pontiac Buick GMC', 'Sandy, UT', '801-555-0142'], ['Vehicle serviced', 'Oil and filter changed', 'Tire(s) rotated', 'Pre-delivery inspection completed']),
  ('04/18/2008', '11,872', ['Utah Motor Vehicle Division', 'Salt Lake City, UT'], ['Registration issued or renewed', 'Passed emissions inspection']),
  ('08/09/2009', '24,315', ['Quick Lane Tire & Auto Center', 'Murray, UT', '801-555-0177'], ['Vehicle serviced', 'Oil and filter changed', 'Cabin air filter replaced']),
  ('06/21/2011', None, ['Utah Police Report', 'West Jordan, UT'], ['Accident reported: minor damage', 'Rear impact with another motor vehicle', 'Vehicle was driven from the scene']),
  ('07/02/2011', '47,560', ['Summit Collision Center', 'West Jordan, UT', '801-555-0193'], ['Vehicle serviced', 'Collision repair facility', 'Rear bumper cover replaced']),
]
OWNER2 = [
  ('10/30/2013', '68,900', ['Auto Auction', 'Salt Lake City, UT'], ['Vehicle sold', 'Title issued or updated', 'New owner reported']),
  ('02/11/2014', '70,215', ['Valley Auto Care', 'Midvale, UT', '801-555-0120'], ['Vehicle serviced', 'Transmission serviced', 'Transmission fluid/filter changed', 'Coolant flushed']),
  ('05/05/2016', '98,440', ['Jiffy Lube #2741', 'Murray, UT', '801-555-0111'], ['Vehicle serviced', 'Oil and filter changed', 'Air filter replaced', 'Wiper(s) replaced']),
  ('11/19/2019', '131,022', ['Tire Pros Draper', 'Draper, UT', '801-555-0165'], ['Four tires replaced', 'Alignment performed', 'Tire(s) balanced']),
  ('03/03/2022', '148,730', ['Sugar House Auto Repair', 'Salt Lake City, UT', '801-555-0188'], ['Vehicle serviced', 'Spark plugs replaced', 'Brake fluid flushed', 'Brakes checked']),
  ('08/15/2024', '156,100', ['Utah Motor Vehicle Division', 'Salt Lake City, UT'], ['Registration issued or renewed', 'Passed emissions inspection', 'Odometer reading reported']),
  ('11/01/2026', '157,350', ['Quick Lane Tire & Auto Center', 'Murray, UT', '801-555-0177'], ['Vehicle serviced', 'Oil and filter changed', 'Tire(s) rotated', 'Brakes checked']),
]
FILLER = ('CARFAX depends on its sources for the accuracy of its information. Errors or omissions may occur. '
          'Please check the vehicle and obtain a vehicle inspection from a qualified mechanic before you buy. '
          'This vehicle history report is based only on information supplied to CARFAX and available as of the report date. '
          'Other information about this vehicle, including problems, may not have been reported to CARFAX. ')

def rows(recs):
    out = []
    for d, odo, src, com in recs:
        out.append(f"<tr><td>{d}</td><td>{odo or ''}</td><td>{'<br>'.join(html.escape(s) for s in src)}</td>"
                   f"<td>{'<br>'.join('- ' + html.escape(c) if i else html.escape(c) for i, c in enumerate(com))}</td></tr>")
    return '\n'.join(out)

page = f"""<!doctype html><html><head><meta charset="utf-8"><title>Vehicle History Report</title>
<style>
 body {{ font: 11pt Helvetica, Arial, sans-serif; color: #111; margin: 28px; }}
 h1 {{ font-size: 20pt; margin: 0 0 4px; }} h2 {{ font-size: 14pt; margin: 22px 0 6px; border-bottom: 2px solid #333; }}
 table {{ width: 100%; border-collapse: collapse; }} th, td {{ border: 1px solid #999; padding: 5px 7px; vertical-align: top; text-align: left; }}
 th {{ background: #eee; }} .small {{ font-size: 8.5pt; color: #444; }} .box {{ border: 1px solid #999; padding: 8px; margin: 8px 0; }}
 .pb {{ page-break-before: always; }}
</style></head><body>
<h1>CARFAX Vehicle History Report</h1>
<div class="small">SAMPLE REPORT FOR TESTING. Synthetic data, not a real vehicle. Report date: 11/28/2026</div>
<div class="box"><strong>2007 PONTIAC G6 GT</strong><br>SEDAN 4 DR &middot; 3.5L V6 SFI &middot; FRONT-WHEEL DRIVE<br>VIN: {VIN}</div>
<h2>Report Summary</h2>
<table><tr><td>Accident / damage reported</td><td>1 accident reported</td></tr>
<tr><td>Owners</td><td>2 previous owners</td></tr><tr><td>Service history records</td><td>9 service history records</td></tr>
<tr><td>Last reported odometer reading</td><td>157,350</td></tr><tr><td>Type of owner</td><td>Personal vehicle</td></tr></table>
<p class="small">{FILLER * 3}</p>
<h2>Ownership History</h2>
<table><tr><th></th><th>Owner 1</th><th>Owner 2</th></tr>
<tr><td>Year purchased</td><td>2007</td><td>2013</td></tr><tr><td>Type of owner</td><td>Personal</td><td>Personal</td></tr>
<tr><td>Estimated length of ownership</td><td>6 yrs. 7 mo.</td><td>13 yrs. 1 mo.</td></tr>
<tr><td>Owned in the following states</td><td>Utah</td><td>Utah</td></tr>
<tr><td>Estimated miles driven per year</td><td>10,400/yr</td><td>6,800/yr</td></tr></table>
<p class="small">The number of owners is estimated. Estimated miles per year are averages, not odometer readings.</p>
<h2>Title History</h2>
<table><tr><td>Damage brands (salvage, junk, rebuilt, fire, flood, hail, lemon)</td><td>Guaranteed: none reported</td></tr>
<tr><td>Odometer brands</td><td>No problem reported</td></tr></table>
<p class="small">{FILLER * 4}</p>
<div class="pb"></div>
<h2>Detailed History</h2>
<h3>Owner 1 &middot; Purchased: 2007 &middot; Personal vehicle</h3>
<table><tr><th>Date</th><th>Mileage</th><th>Source</th><th>Comments</th></tr>
{rows(OWNER1)}
</table>
<p class="small">{FILLER * 2}</p>
<h3>Owner 2 &middot; Purchased: 2013 &middot; Personal vehicle</h3>
<table><tr><th>Date</th><th>Mileage</th><th>Source</th><th>Comments</th></tr>
{rows(OWNER2)}
</table>
<div class="pb"></div>
<h2>Glossary</h2>
<p class="small">Accident indicator: CARFAX receives information about accidents from police reports, collision repair facilities and insurance sources. {FILLER * 3}</p>
<p class="small">Service record: maintenance and repair information reported by service facilities. {FILLER * 3}</p>
<p class="small">&copy; 2026 Sample data for software tests. Visit the vehicle's real report source for a real history.</p>
</body></html>"""

here = os.path.dirname(os.path.abspath(__file__))
open(os.path.join(here, 'carfax-sample.html'), 'w').write(page)
pdf = os.path.join(here, 'carfax-sample.pdf')
import shutil
chrome = next((c for c in ('google-chrome', 'chromium', 'chromium-browser') if shutil.which(c)), 'google-chrome')
subprocess.run([chrome, '--headless=new', '--disable-gpu', '--no-pdf-header-footer', f'--print-to-pdf={pdf}',
                'file://' + os.path.join(here, 'carfax-sample.html')], check=True, capture_output=True)
data = open(pdf, 'rb').read()
msg = f"""From: Sample Owner <owner@example.com>
To: garage@example.com
Subject: Fwd: Your CARFAX Report
Date: {email.utils.formatdate()}
Message-ID: <carfax-sample@test.local>
MIME-Version: 1.0
Content-Type: multipart/mixed; boundary="BOUNDARY"

--BOUNDARY
Content-Type: text/plain; charset=utf-8

history for the g6

--BOUNDARY
Content-Type: application/pdf; name="CARFAX_Report_G6.pdf"
Content-Disposition: attachment; filename="CARFAX_Report_G6.pdf"
Content-Transfer-Encoding: base64

{base64.encodebytes(data).decode()}--BOUNDARY--
"""
open(os.path.join(here, 'carfax-sample.eml'), 'w').write(msg.replace('\n', '\r\n'))
print('VIN', VIN, 'pdf bytes', len(data))
