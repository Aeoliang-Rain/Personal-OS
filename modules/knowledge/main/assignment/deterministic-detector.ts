import { contentFingerprint, createLocator } from '../citation/citation-fragment';
import type { AssignmentDetectionInput, AssignmentDetector, AssignmentPageCandidate, AssignmentSectionType, DetectedSection } from '../../contracts/assignment/assignment-types';

type Block = { pageNumber: number; text: string; start: number; startLine: number; type: AssignmentSectionType | null;
  heading: string; scope: string; boundary: boolean; questions: number; continuation: boolean; hinted: boolean };
const question = /^(?:\d{1,3}[.．、)）](?!\d)|[（(]\d{1,3}[)）]|(?:question|problem|exercise)\s+\d+\b|第\s*\d+\s*题)/i;
const chapter = /^(?:第[一二三四五六七八九十百\d]+[章节篇]|chapter\s+\d+\b|\d{1,2}[.．]\d{1,2}(?:[.．]\d+)*\s+\S)/i;
const ending = /^(?:小结|总结|本章小结|参考文献|目录|contents|references|summary|thank\s+you)\s*[:：.!！。]?$/i;
function clip(text: string) { let result = '', count = 0; for (const character of text.trim()) { if (count++ === 120) break; result += character; } return result; }

const chineseAssignmentRoot = '(?:课后作业题?|作业题|作业)';
const chineseExerciseRoot = '(?:课后习题|课后练习题?|课后思考题|习题|练习题?|思考题)';
const chineseTaskRoot = `(?:${chineseAssignmentRoot}|${chineseExerciseRoot})`;
const chineseSolutionRoot = '(?:参考答案|标准答案|答案解析|参考解答|答案|解答)';
const chineseSolutionSuffix = '(?:参考答案|标准答案|答案解析|参考解答|答案|解答|解析)';
const chineseIndex =
  '(?:第?[\\d一二三四五六七八九十百]+(?:[-~至到][\\d一二三四五六七八九十百]+)?(?:次|题|章|节|讲|周)?|\\(第?[\\d一二三四五六七八九十百]+(?:[-~至到][\\d一二三四五六七八九十百]+)?(?:次|题|章|节|讲|周)?\\))';
const chineseBoundary = '(?:$|[\\d一二三四五六七八九十（(:：、与及和/+&])';
const chineseSolutionBoundary = '(?:$|[\\d一二三四五六七八九十（(:：、与及和/+&\\-–—])';

const chineseCompoundSolution = new RegExp(
  `^${chineseTaskRoot}(?:${chineseIndex})?(?:[:：\\-–—]?${chineseSolutionSuffix}|\\(${chineseSolutionSuffix}\\))${chineseSolutionBoundary}`,
);
const chineseHeading = new RegExp(`^(?:${chineseTaskRoot}|${chineseSolutionRoot})${chineseBoundary}`);
const chineseExcluded = /^(?:课后)?(?:作业题?|习题|练习题?|思考题)(?:要求|安排|说明|提交|讲解|回顾|示例)/;
const chineseAssignment = new RegExp(`^${chineseAssignmentRoot}`);
const chinesePureSolution = new RegExp(`^${chineseSolutionRoot}`);
const chineseMixedWithSolution = new RegExp(
  `(?:[与及和、/+&](?:课后)?(?:作业题?|习题|练习题?|思考题)?(?:${chineseSolutionRoot}|解析${chineseSolutionBoundary})|(?:含|附|带)(?:${chineseSolutionRoot}|解析(?:$|[)）\\d一二三四五六七八九十（(:：、与及和/+&\\-–—])))`,
);
const chineseMixedWithTask = new RegExp(`[与及和、/+&]${chineseTaskRoot}`);

const englishTaskRoot = '(?:homework|assignments?|exercises?|problems?(?:\\s+set)?|questions?|practice(?:\\s+(?:problems?|exercises?|questions?))?)';
const englishSolutionRoot = '(?:(?:reference|sample|model)\\s+)?(?:solutions?(?:\\s+manual)?|answers?(?:\\s+key)?)';
const englishHeading =
  /^(?:homework|assignments?|exercises?|problems?|questions?|practice|(?:(?:reference|sample|model)\s+)?(?:solutions?|answers?))(?:$|\s|[:：\d(/+&])/i;
const englishSentenceVerb = /\b(?:are|is|was|were|will|should|must|can|involve)\b/i;
const englishAssignment = /^(?:homework|assignments?)\b/i;
const englishPureSolution = /^(?:(?:reference|sample|model)\s+)?(?:solutions?|answers?)\b/i;
const englishIndex = '(?:(?:\\s+(?:part\\s+)?|#)?\\d+(?:[.-]\\d+)?|\\s*\\([^()]{1,24}\\))';
const englishCompoundSolution = new RegExp(
  `^${englishTaskRoot}(?:${englishIndex})?(?:(?:\\s*[:\\-–—]\\s*|\\s+)(?:${englishSolutionRoot}|${chineseSolutionSuffix})|\\s*\\((?:${englishSolutionRoot}|${chineseSolutionSuffix})\\))(?:$|\\s*[:\\-–—(/\\d]|\\s+(?:for|to|of|part|ch(?:apter)?)\\b|[\\d一二三四五六七八九十（(:：、与及和/+&])`,
  'i',
);
const englishMixedWithSolution = new RegExp(`(?:\\b(?:and|with)\\b|[&+/])\\s*${englishSolutionRoot}\\b`, 'i');
const englishSolutionMixedWithTask = new RegExp(`^${englishSolutionRoot}\\s*(?:\\band\\b|[&+/])\\s*${englishTaskRoot}\\b`, 'i');

function heading(text: string): { type: AssignmentSectionType; scope: string } | null {
  const normalized = text.normalize('NFKC').replace(/^\s*#{1,6}\s*/, '').trim();
  if (normalized.length > 140 || /[。!?！？]/.test(normalized)) return null;
  const scope = normalized.match(/^(第[一二三四五六七八九十百\d]+章|chapter\s+\d+)\s*[:：.-]?\s*/i);
  const value = normalized.slice(scope?.[0].length ?? 0).replace(/^\d+(?:\.\d+)*\s*[.、:：]?\s*/, '');
  // Chinese slide headings often have spaces between glyphs. Sentence mentions are not headings.
  const compact = value.replace(/\s+/g, '');
  const isChineseCompoundSolution = chineseCompoundSolution.test(compact);
  const isChinese = isChineseCompoundSolution || chineseHeading.test(compact);
  const isEnglish = !isChinese && englishHeading.test(value);
  if (!isChinese && !isEnglish) return null;
  if (isEnglish && englishSentenceVerb.test(value)) return null;
  if (isChinese && chineseExcluded.test(compact)) return null;
  const scopeValue = scope?.[1].toLowerCase() ?? '';
  if (isChinese) {
    if (isChineseCompoundSolution || chinesePureSolution.test(compact)) {
      return { type: chineseMixedWithTask.test(compact) ? 'mixed' : 'solution', scope: scopeValue };
    }
    if (chineseMixedWithSolution.test(compact)) return { type: 'mixed', scope: scopeValue };
    return { type: chineseAssignment.test(compact) ? 'assignment' : 'exercise', scope: scopeValue };
  }
  const isEnglishSolution = englishPureSolution.test(value) || englishCompoundSolution.test(value);
  if (isEnglishSolution) {
    return { type: englishSolutionMixedWithTask.test(value) || chineseMixedWithTask.test(compact) ? 'mixed' : 'solution', scope: scopeValue };
  }
  if (englishMixedWithSolution.test(value) || chineseMixedWithSolution.test(compact)) {
    return { type: 'mixed', scope: scopeValue };
  }
  return { type: englishAssignment.test(value) ? 'assignment' : 'exercise', scope: scopeValue };
}

function blocks(input: AssignmentDetectionInput): Block[] {
  const output: Block[] = [], hinted = new Set(input.hints?.pages ?? []);
  for (const page of input.pages) {
    const lines: { text: string; start: number; unitStart: number }[] = []; let offset = 0, unitStart = 0;
    for (const text of page.text.split('\n')) {
      if (lines.length >= 100000) throw new Error('单页文本行数超过本地检测限制');
      lines.push({ text, start: offset, unitStart }); offset += Array.from(text).length + 1; unitStart += text.length + 1;
    }
    const cuts = lines.map((line, index) => ({ ...line, index, h: heading(line.text), boundary: chapter.test(line.text.trim().replace(/^#+\s*/, '')) || ending.test(line.text.trim()) }))
      .filter(line => line.index === 0 || line.h || line.boundary);
    if (cuts.length > 2000 || output.length + cuts.length > 10000) throw new Error('文本分区超过本地检测限制');
    for (let index = 0; index < cuts.length; index++) {
      const cut = cuts[index], end = cuts[index + 1]?.unitStart ?? page.text.length;
      const text = page.text.slice(cut.unitStart, end);
      if (!text.trim()) continue;
      const meaningful = text.split('\n').map(line => line.trim()).filter(Boolean);
      const questions = meaningful.filter(line => question.test(line)).length;
      output.push({ pageNumber: page.pageNumber, text, start: cut.start, startLine: cut.index + 1, type: cut.h?.type ?? null,
        heading: cut.h ? clip(cut.text) : '', scope: cut.h?.scope ?? '', boundary: cut.boundary && !cut.h,
        questions, continuation: /^(?:求|试(?:说明|证明|计算)|证明|计算|解释|说明|比较|讨论|calculate\b|explain\b|prove\b)/i.test(meaningful[0] ?? ''), hinted: hinted.has(page.pageNumber) });
    }
  }
  return output;
}
function confidence(block: Block) { return block.type ? (block.questions ? 0.92 : 0.72) : 0.42; }

/** Local rules over stored text only. Deliberately stops on prose, empty pages and chapter/answer boundaries. */
export class DeterministicDetector implements AssignmentDetector {
  candidates(input: AssignmentDetectionInput): AssignmentPageCandidate[] {
    const byPage = new Map<number, AssignmentPageCandidate>();
    for (const block of blocks(input)) {
      if (!block.type && !block.hinted) continue;
      const prior = byPage.get(block.pageNumber), reasons = [block.type ? 'section_heading' : 'cached_profile', ...(block.questions ? ['numbered_questions'] : []), ...(block.hinted && block.type ? ['cached_profile'] : [])];
      if (prior) {
        prior.reasons = [...new Set([...prior.reasons, ...reasons])];
        if (confidence(block) > prior.confidence) { prior.sectionType = block.type ?? 'exercise'; prior.confidence = confidence(block); prior.quote = clip(block.heading || block.text); }
        continue;
      }
      byPage.set(block.pageNumber, { pageNumber: block.pageNumber, sectionType: block.type ?? 'exercise', confidence: confidence(block), reasons, quote: clip(block.heading || block.text) });
    }
    return [...byPage.values()];
  }
  detect(input: AssignmentDetectionInput): DetectedSection[] {
    const sections: DetectedSection[] = []; let active: (DetectedSection & { scope: string; lastPage: number }) | null = null;
    for (const block of blocks(input)) {
      const contiguous = active && block.pageNumber <= active.lastPage + 1;
      const compatible = active && block.type === active.sectionType && (!block.scope || block.scope === active.scope);
      if (block.boundary || !contiguous || (block.type && !compatible)) active = null;
      const starts = !!block.type || (block.hinted && block.questions > 0 && !block.boundary);
      if (!active && starts) {
        if (sections.length >= 500) throw new Error('候选区域超过 500 个，请缩小文档后重试');
        active = { sectionType: block.type ?? 'exercise', ranges: [], confidence: confidence(block), evidence: [], scope: block.scope, lastPage: block.pageNumber };
        sections.push(active);
      } else if (active && !block.type && !block.questions && !block.continuation) active = null;
      if (!active) continue;
      if (active.ranges.length >= 2000) throw new Error('区域定位数量超过本地检测限制');
      active.lastPage = block.pageNumber;
      active.ranges.push({ pageNumber: block.pageNumber, location: createLocator(input.parserType, block.start, block.text, block.startLine), contentFingerprint: contentFingerprint(block.text) });
      if (block.questions && active.evidence[0]?.reason === 'section_heading') active.confidence = Math.max(active.confidence, 0.9);
      if (active.evidence.length < 3) active.evidence.push({ pageNumber: block.pageNumber,
        reason: block.type ? 'section_heading' : block.questions ? 'numbered_questions' : 'question_continuation', quote: clip(block.heading || block.text) });
    }
    return sections.map(({ sectionType, ranges, confidence: score, evidence }) => ({ sectionType, ranges, confidence: score, evidence }));
  }
}
