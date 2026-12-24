/** The PDF report: one Letter page with a vehicle's totals, MPG and monthly fuel spending over a period. */
import type { Report } from '@pawsitivemileage/contracts';
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';

const PAGE = { width: 612, height: 792, margin: 48 };
const CONTENT = PAGE.width - 2 * PAGE.margin;

const color = (hex: string) => rgb(...([1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number]));
const INK = color('#23252b');
const MUTED = color('#6c665d');
const GRID = color('#e6ddcf');
const TILE = color('#f7f3ec');
const MARK = color('#a65a26');

const money = (value: number) => `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const number = (value: number, digits = 0) => value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** '2026-05' → 'May 2026', '2026-05-09' → 'May 9, 2026' */
function dateLabel(date: string): string {
  const [year, month, day] = date.split('-');
  return `${MONTHS[Number(month) - 1]} ${day ? `${Number(day)}, ` : ''}${year}`;
}

/** Round axis steps from `min` to `max`, about four of them */
function axis(min: number, max: number): number[] {
  const rough = Math.max(max - min, 1) / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((n) => n * power).find((n) => n >= rough)!;
  const first = Math.floor(min / step);
  const last = Math.max(Math.ceil(max / step), first + 1);
  return Array.from({ length: last - first + 1 }, (_, i) => (first + i) * step);
}

interface Chart {
  title: string;
  empty: string;
  ticks: number[];
  tickLabel(value: number): string;
  /** First and last label under the plot */
  ends: [string, string];
  draw(plot: { left: number; right: number; y(value: number): number }): void;
}

export async function renderReport(report: Pick<Report, 'vehicle' | 'dateRange' | 'fuelSummary' | 'maintenanceSummary' | 'charts'>): Promise<Uint8Array> {
  const { vehicle, dateRange, fuelSummary: fuel, maintenanceSummary: maintenance, charts } = report;
  const doc = await PDFDocument.create();
  const page = doc.addPage([PAGE.width, PAGE.height]);
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  // The built-in fonts have Western European characters only; anything else would throw
  const supported = new Set(regular.getCharacterSet());
  const printable = (text: string) => [...text.normalize('NFC')].map((c) => (supported.has(c.codePointAt(0)!) ? c : '?')).join('');
  const { text, textRight } = writer(page, printable);

  const name = fit(printable(vehicle.nickname), bold, 22, CONTENT);
  doc.setTitle(`${name} - vehicle report`);
  doc.setCreator('PawsitiveMileage');

  const { startDate, endDate } = dateRange;
  const period = startDate && endDate ? `${dateLabel(startDate)} to ${dateLabel(endDate)}`
    : startDate ? `From ${dateLabel(startDate)}` : endDate ? `Until ${dateLabel(endDate)}` : 'No records yet';
  text('PawsitiveMileage vehicle report', PAGE.margin, 732, regular, 10, MUTED);
  text(name, PAGE.margin, 704, bold, 22);
  text(fit(printable(`${vehicle.year} ${vehicle.make} ${vehicle.model}`), regular, 12, CONTENT), PAGE.margin, 684, regular, 12);
  text(period, PAGE.margin, 667, regular, 11, MUTED);

  const tiles: Array<[label: string, value: string, detail: string]> = [
    ['Fuel cost', money(fuel.totalSpent), `${number(fuel.fillupCount)} fill-up${fuel.fillupCount === 1 ? '' : 's'}`],
    ['Maintenance cost', money(maintenance.totalCost), `${number(maintenance.recordCount)} record${maintenance.recordCount === 1 ? '' : 's'}`],
    ['Total cost', money(fuel.totalSpent + maintenance.totalCost), 'fuel and maintenance'],
    ['Average MPG', fuel.averageMpg === null ? '-' : number(fuel.averageMpg, 1), 'full fill-ups'],
    ['Miles driven', number(fuel.totalMiles), 'between fill-ups'],
    ['Gallons', number(fuel.totalGallons, 1), 'fuel added'],
  ];
  const gap = 10;
  const tileWidth = (CONTENT - 2 * gap) / 3;
  tiles.forEach(([label, value, detail], i) => {
    const x = PAGE.margin + (i % 3) * (tileWidth + gap);
    const y = 584 - Math.floor(i / 3) * 72;
    page.drawRectangle({ x, y, width: tileWidth, height: 62, color: TILE });
    text(label, x + 10, y + 45, regular, 9, MUTED);
    text(value, x + 10, y + 24, bold, 16);
    text(detail, x + 10, y + 9, regular, 8, MUTED);
  });

  function chart(bottom: number, { title, empty, ticks, tickLabel, ends, draw }: Chart) {
    const height = 130;
    const left = PAGE.margin + 40;
    const right = PAGE.width - PAGE.margin;
    text(title, PAGE.margin, bottom + height + 18, bold, 12);
    if (ticks.length === 0) {
      text(empty, PAGE.margin, bottom + height - 6, regular, 10, MUTED);
      return;
    }
    const y = (value: number) => bottom + ((value - ticks[0]) / (ticks.at(-1)! - ticks[0])) * height;
    for (const tick of ticks) {
      page.drawLine({ start: { x: left, y: y(tick) }, end: { x: right, y: y(tick) }, thickness: 0.5, color: GRID });
      textRight(tickLabel(tick), left - 6, y(tick) - 3, regular, 8, MUTED);
    }
    draw({ left, right, y });
    text(ends[0], left, bottom - 14, regular, 8, MUTED);
    if (ends[1] !== ends[0]) textRight(ends[1], right, bottom - 14, regular, 8, MUTED);
  }

  const mpg = charts.mpgOverTime;
  const mpgs = mpg.map((p) => p.mpg);
  chart(306, {
    title: 'MPG per fill-up',
    empty: 'No MPG in this period: it takes two full fill-ups.',
    ticks: mpg.length > 0 ? axis(Math.min(...mpgs), Math.max(...mpgs)) : [],
    tickLabel: (value) => number(value, Number.isInteger(value) ? 0 : 1),
    ends: mpg.length > 0 ? [dateLabel(mpg[0].date), dateLabel(mpg.at(-1)!.date)] : ['', ''],
    draw({ left, right, y }) {
      const time = (date: string) => Date.parse(date);
      const [from, to] = [time(mpg[0].date), time(mpg.at(-1)!.date)];
      const points = mpg.map((p) => ({ x: to === from ? left : left + ((time(p.date) - from) / (to - from)) * (right - left), y: y(p.mpg) }));
      for (let i = 1; i < points.length; i++) page.drawLine({ start: points[i - 1], end: points[i], thickness: 1.5, color: MARK });
      if (points.length <= 40) for (const point of points) page.drawCircle({ ...point, size: 2.5, color: MARK });
    },
  });

  const months = everyMonth(charts.monthlySpending);
  chart(96, {
    title: 'Fuel spending per month',
    empty: 'No fill-ups in this period.',
    ticks: months.length > 0 ? axis(0, Math.max(...months.map((m) => m.totalSpent))) : [],
    tickLabel: (value) => `$${number(value)}`,
    ends: months.length > 0 ? [dateLabel(months[0].month), dateLabel(months.at(-1)!.month)] : ['', ''],
    draw({ left, right, y }) {
      const slot = (right - left) / months.length;
      const width = Math.min(slot * 0.8, 28);
      months.forEach(({ totalSpent }, i) => {
        if (totalSpent > 0) page.drawRectangle({ x: left + i * slot + (months.length > 1 ? (slot - width) * (i / (months.length - 1)) : 0), y: y(0), width, height: y(totalSpent) - y(0), color: MARK });
      });
    },
  });

  text(`Created ${dateLabel(new Date().toISOString().slice(0, 10))} (UTC)`, PAGE.margin, 40, regular, 8, MUTED);
  return doc.save();
}

/** Months without a fill-up as $0, so that the bars keep their distance in time */
function everyMonth(spending: Report['charts']['monthlySpending']): Report['charts']['monthlySpending'] {
  if (spending.length === 0) return [];
  const index = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5)) - 1;
  const first = index(spending[0].month);
  const spent = new Map(spending.map((m) => [index(m.month), m.totalSpent]));
  return Array.from({ length: index(spending.at(-1)!.month) - first + 1 }, (_, i) => ({
    month: `${String(Math.floor((first + i) / 12)).padStart(4, '0')}-${String(((first + i) % 12) + 1).padStart(2, '0')}`,
    totalSpent: spent.get(first + i) ?? 0,
  }));
}

/** `text`, shortened with an ellipsis if it's wider than `width` */
function fit(text: string, font: PDFFont, size: number, width: number): string {
  if (font.widthOfTextAtSize(text, size) <= width) return text;
  const chars = [...text];
  while (chars.length > 0 && font.widthOfTextAtSize(`${chars.join('')}…`, size) > width) chars.pop();
  return `${chars.join('')}…`;
}

function writer(page: PDFPage, printable: (text: string) => string) {
  const text = (value: string, x: number, y: number, font: PDFFont, size: number, ink = INK) =>
    page.drawText(printable(value), { x, y, font, size, color: ink });
  const textRight = (value: string, x: number, y: number, font: PDFFont, size: number, ink = INK) =>
    text(value, x - font.widthOfTextAtSize(printable(value), size), y, font, size, ink);
  return { text, textRight };
}
