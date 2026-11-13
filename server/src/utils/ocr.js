import fs from 'fs';
import path from 'path';
import { createWorker } from 'tesseract.js';
import pdfParse from 'pdf-parse/lib/pdf-parse.js';

const IMG = /\.(png|jpe?g|bmp|webp|tiff?)$/i;
const PDF = /\.pdf$/i;
const num = s => parseFloat(String(s).replace(',', '.'));
const round2 = v => Math.round(v * 100) / 100;

const SEM_MAP = {
  FIRST: 1, SECOND: 2, THIRD: 3, FOURTH: 4, FIFTH: 5, SIXTH: 6, SEVENTH: 7, EIGHTH: 8,
  '1ST': 1, '2ND': 2, '3RD': 3, '4TH': 4, '5TH': 5, '6TH': 6, '7TH': 7, '8TH': 8,
};

function normCode(code) {
  return String(code || '').replace(/^\(+|\)+$/g, '').replace(/\s+/g, '').toUpperCase();
}

function fmtCode(code) {
  let s = String(code || '').replace(/\s+/g, ' ').trim();
  if (s.startsWith('(') && s.endsWith(')')) s = s.slice(1, -1).trim();
  return s;
}

function parseMarksObtained(raw) {
  const s = String(raw || '').trim();
  if (/^\d{1,3}$/.test(s) && Number(s) <= 100) return Number(s);
  if (s.endsWith('100') && s.length >= 5) return 100;
  const last2 = s.match(/(\d{2})$/);
  if (last2) return Number(last2[1]);
  const last1 = s.match(/(\d)$/);
  return last1 ? Number(last1[1]) : 0;
}

function parseDateVal(str) {
  const m = String(str || '').match(/(\d{2})\/(\d{2})\/(\d{4})/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : '';
}

function parseMbmSection(secText, index) {
  const semMatch = secText.match(/\b(FIRST|SECOND|THIRD|FOURTH|FIFTH|SIXTH|SEVENTH|EIGHTH|[1-8](?:ST|ND|RD|TH))\s+SEMESTER\b/i);
  const semNum = semMatch ? (SEM_MAP[semMatch[1].toUpperCase()] || null) : null;
  const semester = semNum ? `Sem ${semNum}` : (semMatch ? semMatch[0] : `Section ${index + 1}`);
  const examMatch = secText.match(/Examination\s+([^\r\n]+)/i);
  const exam = examMatch ? examMatch[1].replace(/\s+/g, ' ').trim() : '';
  const dateMatch = secText.match(/RESULT\s+DECLARE\s+DATE\s*:\s*(\d{2}\/\d{2}\/\d{4})/i);
  const declareDate = dateMatch ? dateMatch[1] : '';
  const sortDate = parseDateVal(declareDate);

  const sgpaMatch = secText.match(/\bSGPA\s*[:=\-]?\s*(\d{1,2}(?:[.,]\d{1,2})?)/i);
  const sgpa = sgpaMatch ? num(sgpaMatch[1]) : null;

  const resMatch = secText.match(/RESULT\s*:\s*([^\r\n]+)/i);
  const resultLine = resMatch ? resMatch[1].replace(/\s+/g, ' ').trim() : '';
  const atktMatch = resultLine.match(/ATKT\s+IN\s+(.+)$/i);
  const atktCodes = atktMatch
    ? atktMatch[1].split(',').map(c => fmtCode(c)).filter(Boolean)
    : [];

  // Normalize lines inside the section to reconstruct wrapped subject rows
  const cleanedLines = [];
  for (const rawLine of secText.split(/\r?\n/)) {
    const line = rawLine.replace(/\s+/g, ' ').trim();
    if (!line) continue;
    if (/^(?:MBM UNIVERSITY|B\.E\.\(CBCS\)|PROVISIONAL MARKSHEET|CANDIDATE'S NAME|FATHER'S NAME|MOTHER'S NAME|Examination\s+\d|CODESUBJECTS|CODE\s+SUBJECTS|Note\s*-|FIRST SEMESTER TOTAL|THIRD SEMESTER TOTAL|GRAND TOTAL|SGPA|RESULT|BE\d+CO|4CSE87C)/i.test(line) || /^(?:MAX|MKS\.|MIN|MARKS|OBT\.|INT|Total|Grade|Point|Credit|CiGi=?|Ci\*Gi|70|30|50|100|JODHPUR|CODE|SUBJECTS)$/i.test(line)) {
      cleanedLines.push('\n');
      continue;
    }
    if (/^(?:THEORY TOTAL|TOTAL OF PRACTICALS|SESSIONALS\s*:|SEMESTER TOTAL)/i.test(line)) {
      cleanedLines.push('\n');
      continue;
    }
    cleanedLines.push(line);
  }

  // Rejoin wrapped fragments and split right after each row's Ci*Gi decimal (e.g. "21.00")
  const flat = cleanedLines.join(' ').replace(/\s*\n\s*/g, '\n').replace(/[ \t]+/g, ' ');
  const rowRegex = /(\(?[0-9]?[A-Z]{2,5}\d{2,3}[A-Z]?\s*\([A-Z]{2,6}\)\)?)\s*([A-Z0-9 &/.,()-]+?)\s*(100(?:35|50))([A0-9]+?)([R*]*)(A\+|B\+|C\+|O|A|B|C|P|F|AB)(\d{1,2}\.0)(\d\.[05])(\d{1,2}\.\d{2})(?=\s|$)/g;

  const subjects = [];
  for (const block of flat.split('\n')) {
    const b = block.trim();
    if (!b) continue;
    let m;
    while ((m = rowRegex.exec(b)) !== null) {
      const code = fmtCode(m[1]);
      const subjectName = m[2].replace(/\s+/g, ' ').trim();
      const marks = parseMarksObtained(m[4]);
      const grade = m[6];
      const gradePoint = num(m[7]);
      const credit = num(m[8]);
      const ciGi = num(m[9]);
      const passed = grade !== 'F' && grade !== 'AB' && gradePoint > 0;
      subjects.push({
        code,
        normCode: normCode(code),
        subject: `${code} ${subjectName}`,
        name: subjectName,
        marks,
        maxMarks: 100,
        grade,
        gradePoint,
        credit,
        ciGi,
        passed,
        semester,
        semNum,
        declareDate,
      });
    }
  }

  return { index, semNum, semester, exam, declareDate, sortDate, sgpa, resultLine, atktCodes, subjects };
}

function parseMbmMarksheets(text) {
  const rawSections = text.split(/(?=MBM UNIVERSITY,\s*JODHPUR)/i).map(s => s.trim()).filter(Boolean);
  const parsedSections = rawSections
    .map((sec, idx) => parseMbmSection(sec, idx))
    .filter(s => s.subjects.length > 0 || s.sgpa != null || s.resultLine);

  if (parsedSections.length === 0) return null;

  // Sort chronologically by declareDate, preserving original order as tie-breaker
  const ordered = [...parsedSections].sort((a, b) => {
    if (a.sortDate && b.sortDate && a.sortDate !== b.sortDate) return a.sortDate.localeCompare(b.sortDate);
    return a.index - b.index;
  });

  // Track each subject across all attempts in chronological order
  const bySubject = new Map();
  for (const sec of ordered) {
    for (const sub of sec.subjects) {
      const prev = bySubject.get(sub.normCode);
      const everFailed = (prev?.everFailed || false) || !sub.passed;
      bySubject.set(sub.normCode, { ...sub, everFailed });
    }
    // Also mark any code explicitly listed in RESULT : ATKT IN ... as failed if subject row wasn't parsed
    for (const ac of sec.atktCodes) {
      const nc = normCode(ac);
      const prev = bySubject.get(nc);
      if (!prev) {
        bySubject.set(nc, {
          code: ac, normCode: nc, subject: ac, name: ac,
          marks: 0, maxMarks: 100, grade: 'F', gradePoint: 0, credit: 0, ciGi: 0,
          passed: false, everFailed: true, semester: sec.semester, semNum: sec.semNum, declareDate: sec.declareDate,
        });
      }
    }
  }

  const allLatest = [...bySubject.values()];
  const activeAtkts = allLatest.filter(s => !s.passed);
  const deadBacklogsList = allLatest.filter(s => s.everFailed && s.passed);

  let totalCredits = 0;
  let totalCiGi = 0;
  for (const s of allLatest) {
    if (s.credit > 0) {
      totalCredits += s.credit;
      totalCiGi += s.ciGi;
    }
  }

  let cgpa = totalCredits > 0 ? round2(totalCiGi / totalCredits) : null;
  if (cgpa == null) {
    const withSgpa = ordered.filter(s => s.sgpa != null && s.sgpa > 0);
    if (withSgpa.length) cgpa = withSgpa[withSgpa.length - 1].sgpa;
    else if (ordered[ordered.length - 1]?.sgpa != null) cgpa = ordered[ordered.length - 1].sgpa;
  }

  const backlogs = activeAtkts.length;
  const deadBacklogs = deadBacklogsList.length;
  const resultStatus = activeAtkts.length > 0
    ? `ATKT in ${activeAtkts.map(s => s.code).join(', ')}`
    : deadBacklogs > 0
      ? `PASS (${deadBacklogs} cleared ATKT)`
      : 'PASS';

  // Consolidate per-semester summary
  const semMap = new Map();
  for (const sec of ordered) {
    const key = sec.semNum || sec.semester;
    if (!semMap.has(key)) {
      semMap.set(key, {
        semester: sec.semester,
        semNum: sec.semNum || 99,
        attempts: 0,
        latestDate: sec.declareDate,
        fallbackSgpa: sec.sgpa,
      });
    }
    const entry = semMap.get(key);
    entry.attempts += 1;
    if (sec.declareDate) entry.latestDate = sec.declareDate;
    if (sec.sgpa != null) entry.fallbackSgpa = sec.sgpa;
  }

  const semesters = [...semMap.values()]
    .sort((a, b) => a.semNum - b.semNum)
    .map(sem => {
      const subs = allLatest.filter(s => (s.semNum || s.semester) === (sem.semNum === 99 ? sem.semester : sem.semNum));
      const cr = subs.reduce((acc, s) => acc + (s.credit || 0), 0);
      const pts = subs.reduce((acc, s) => acc + (s.ciGi || 0), 0);
      const active = subs.filter(s => !s.passed).map(s => s.code);
      const cleared = subs.filter(s => s.everFailed && s.passed).map(s => s.code);
      return {
        semester: sem.semester,
        sgpa: cr > 0 ? round2(pts / cr) : sem.fallbackSgpa,
        credits: cr,
        activeAtkts: active,
        clearedAtkts: cleared,
        status: active.length ? `ATKT (${active.join(', ')})` : (cleared.length ? `PASS (${cleared.length} cleared)` : 'PASS'),
      };
    });

  const subjects = allLatest.map(s => ({
    code: s.code,
    subject: s.subject,
    marks: s.marks,
    grade: s.grade,
    credit: s.credit,
    semester: s.semester,
    status: !s.passed ? 'ATKT' : (s.everFailed ? 'Cleared' : 'Pass'),
  }));

  return { cgpa, backlogs, deadBacklogs, subjects, resultStatus, semesters };
}

// Subject-wise marks: lines such as "Data Structures 78 A" or "CS301 Operating Systems 85 90 A+"
function parseSubjects(text) {
  const out = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+/g, ' ').trim();
    if (line.length < 6 || /cgpa|sgpa|spi|cpi|percentage|total|result|semester|university|roll|name/i.test(line)) continue;
    const m = line.match(/^(?:[A-Z]{2,4}[- ]?\d{3,4}\s+)?([A-Za-z][A-Za-z &/().-]{3,50}?)\s+(\d{1,3}(?:\.\d+)?)(?:\s+\d{1,3}(?:\.\d+)?)*\s*([A-F][+]?|AB|F|P)?$/);
    if (!m) continue;
    const marks = num(m[2]);
    if (marks < 0 || marks > 100) continue;
    out.push({ subject: m[1].trim(), marks, grade: m[3] || null });
    if (out.length >= 15) break;
  }
  return out;
}

// Extract CGPA, backlogs (active / dead) and subject marks from marksheet text
export function parseMarksheet(text) {
  if (/MBM UNIVERSITY/i.test(text) || (/PROVISIONAL MARKSHEET/i.test(text) && /SGPA/i.test(text))) {
    const mbm = parseMbmMarksheets(text);
    if (mbm) return mbm;
  }

  let cgpa = null, backlogs = null, deadBacklogs = null, resultStatus = null;
  // Prefer cumulative grade (CGPA/CPI) over semester grade (SGPA/SPI)
  for (const re of [/\b(?:CGPA|CPI)\s*[:=\-]?\s*(\d{1,2}(?:[.,]\d{1,2})?)/i, /\b(?:SGPA|SPI|GPA)\s*[:=\-]?\s*(\d{1,2}(?:[.,]\d{1,2})?)/i]) {
    const g = text.match(re);
    if (g) { const v = num(g[1]); if (v > 0 && v <= 10) { cgpa = v; break; } }
  }
  if (cgpa == null) {
    const p = text.match(/(?:percentage|%)\s*[:=\-]?\s*(\d{2}(?:\.\d{1,2})?)/i);
    if (p) cgpa = Math.round((num(p[1]) / 9.5) * 100) / 100; // approx conversion
  }
  const dead = text.match(/dead\s*backlogs?\s*[:=\-]?\s*(\d+)/i);
  if (dead) deadBacklogs = parseInt(dead[1], 10);
  const atktIn = text.match(/RESULT\s*:\s*(ATKT\s+IN\s+[^\r\n]+)/i);
  if (atktIn) {
    const codes = atktIn[1].replace(/^ATKT\s+IN\s+/i, '').split(',').map(x => x.trim()).filter(Boolean);
    backlogs = codes.length;
    resultStatus = `ATKT in ${codes.join(', ')}`;
  } else {
    const active = text.match(/(?:active\s*)?(?:backlogs?|arrears?|ATKT|fail(?:ed)?)\s*(?:subjects?|papers?)?\s*[:=\-]?\s*(\d+)/i);
    if (active && !/dead\s*backlog/i.test(active[0])) backlogs = parseInt(active[1], 10);
    else if (/\bpass(?:ed)?\b|\bresult\s*[:\-]?\s*pass/i.test(text)) { backlogs = 0; resultStatus = 'PASS'; }
  }
  const subjects = parseSubjects(text);
  if (backlogs == null && subjects.some(s => s.grade === 'F')) backlogs = subjects.filter(s => s.grade === 'F').length;
  return { cgpa, backlogs, deadBacklogs, subjects, resultStatus, semesters: [] };
}

async function ocrImage(filePath) {
  const worker = await createWorker('eng');
  try { return (await worker.recognize(filePath)).data.text; } finally { await worker.terminate(); }
}

export async function runOcr(filePath) {
  const empty = status => ({ status, text: '', cgpa: null, backlogs: null, deadBacklogs: null, subjects: [], resultStatus: null, semesters: [] });
  try {
    let text = '';
    if (PDF.test(filePath)) {
      text = (await pdfParse(fs.readFileSync(filePath))).text || '';
      if (text.trim().length < 20) return empty('skipped');
    } else if (IMG.test(filePath)) {
      text = await ocrImage(filePath);
    } else {
      return empty('skipped');
    }
    return { status: 'done', text, ...parseMarksheet(text) };
  } catch (e) {
    return { ...empty('failed'), text: String(e.message || e) };
  }
}

// Plain text of a resume (PDF text layer, or OCR for images) used for skill matching / AI analysis
export async function extractResumeText(filePath) {
  try {
    if (/\.pdf$/i.test(filePath)) return ((await pdfParse(fs.readFileSync(filePath))).text || '').slice(0, 20000);
    if (IMG.test(filePath)) return (await ocrImage(filePath)).slice(0, 20000);
  } catch (e) { console.error('Resume text extraction failed:', path.basename(filePath), e.message); }
  return '';
}
