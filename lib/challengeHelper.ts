// 챌린지 자동 조회, 생성 및 기간 조절 헬퍼 함수
import { notion, NOTION_CHALLENGE_DB_ID } from './notion';
import { Challenge } from './types';
import { getKstDateParts, parseDateParts } from './dateUtils';

// 주어진 연, 월의 마지막 날짜(28~31) 구하기
export function getDaysInMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate();
}

/**
 * 날짜 문자열(YYYY-MM-DD)에서 타임존 오차 없이 연·월 추출
 */
function extractYearMonth(dateStr?: string): { year: number; month: number; normalizedDate: string } {
  const cleaned = (dateStr || '').trim().replace(/\./g, '-').slice(0, 10);
  const match = cleaned.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (match) {
    return {
      year: parseInt(match[1], 10),
      month: parseInt(match[2], 10),
      normalizedDate: cleaned,
    };
  }
  // 한국 표준시(KST) 기준 오늘 날짜 fallback
  const nowKst = new Date(Date.now() + 9 * 60 * 60 * 1000);
  const year = nowKst.getUTCFullYear();
  const month = nowKst.getUTCMonth() + 1;
  const day = String(nowKst.getUTCDate()).padStart(2, '0');
  return {
    year,
    month,
    normalizedDate: `${year}-${String(month).padStart(2, '0')}-${day}`,
  };
}

/**
 * 날짜(YYYY-MM-DD)를 기준으로 해당 월 챌린지를 찾고, 없으면 노션에 자동 생성
 */
export async function getOrCreateChallengeByDate(dateStr?: string): Promise<Challenge> {
  const { year, month } = parseDateParts(dateStr) ?? getKstDateParts();
  const lastDay = getDaysInMonth(year, month);

  const monthStr = String(month).padStart(2, '0');
  const defaultStartDate = `${year}-${monthStr}-01`;
  const defaultTitle = `${year}년 ${month}월 챌린지(${month}/1~${month}/${lastDay})`;

  if (!NOTION_CHALLENGE_DB_ID) {
    throw new Error('NOTION_CHALLENGE_DB_ID 환경변수가 설정되지 않았습니다.');
  }

  // 1. 기존 노션 챌린지 DB에서 해당 월 챌린지 검색
  const searchFilter = {
    or: [
      {
        property: '*챌린지 이름',
        title: {
          contains: `${year}년 ${month}월`,
        },
      },
      {
        property: '*챌린지 시작일',
        date: {
          equals: defaultStartDate,
        },
      },
    ],
  };

  try {
    const queryRes = await notion.databases.query({
      database_id: NOTION_CHALLENGE_DB_ID,
      filter: searchFilter,
      page_size: 1,
    });

    if (queryRes.results.length > 0) {
      const page = queryRes.results[0] as any;
      return parseChallengePage(page);
    }

    // 2. 없으면 노션 챌린지 DB에 새 월간 챌린지 페이지 자동 생성
    const newPage = await notion.pages.create({
      parent: { database_id: NOTION_CHALLENGE_DB_ID },
      properties: {
        '*챌린지 이름': {
          title: [
            {
              type: 'text',
              text: { content: defaultTitle },
            },
          ],
        },
        '*챌린지 시작일': {
          date: {
            start: defaultStartDate,
          },
        },
        '*희망 일수': {
          number: lastDay,
        },
        '상태': {
          status: {
            name: '진행 중',
          },
        },
      },
    });

    return parseChallengePage(newPage);
  } catch (err: any) {
    console.error('챌린지 자동 생성/조회 오류:', err);
    throw err;
  }
}

/**
 * 새 독서 챌린지를 노션 DB에 직접 생성
 */
export async function createChallenge(
  startDate: string,
  targetDays: number,
  title?: string
): Promise<Challenge> {
  if (!NOTION_CHALLENGE_DB_ID) {
    throw new Error('NOTION_CHALLENGE_DB_ID 환경변수가 설정되지 않았습니다.');
  }

  const { year, month } = parseDateParts(startDate) ?? getKstDateParts();
  const lastDay = getDaysInMonth(year, month);
  const challengeTitle =
    title?.trim() || `${year}년 ${month}월 챌린지(${month}/1~${month}/${lastDay})`;

  const newPage = await notion.pages.create({
    parent: { database_id: NOTION_CHALLENGE_DB_ID },
    properties: {
      '*챌린지 이름': {
        title: [{ type: 'text', text: { content: challengeTitle } }],
      },
      '*챌린지 시작일': {
        date: { start: startDate },
      },
      '*희망 일수': {
        number: targetDays,
      },
      '상태': {
        status: { name: '진행 중' },
      },
    },
  });

  return parseChallengePage(newPage);
}

/**
 * 챌린지 기간 및 일수 수동 조절 (1주, 2주, 1달, 2달, 사용자 커스텀)
 */
export async function updateChallengePeriod(
  challengeId: string,
  startDate: string,
  targetDays: number,
  title?: string
): Promise<Challenge> {
  const updateProps: any = {
    '*챌린지 시작일': {
      date: {
        start: startDate,
      },
    },
    '*희망 일수': {
      number: targetDays,
    },
  };

  if (title) {
    updateProps['*챌린지 이름'] = {
      title: [{ type: 'text', text: { content: title } }],
    };
  }

  const updatedPage = await notion.pages.update({
    page_id: challengeId,
    properties: updateProps,
  });

  return parseChallengePage(updatedPage);
}

/**
 * 노션 원본 페이지 객체를 Challenge 인터페이스로 변환
 */
export function parseChallengePage(page: any): Challenge {
  const props = page.properties;

  const titleProp = props['*챌린지 이름'] || props['이름'];
  const title = titleProp?.title?.map((t: any) => t.plain_text).join('') || '이름 없음';

  const startDateProp = props['*챌린지 시작일'];
  const startDate = startDateProp?.date?.start || '';

  const targetDaysProp = props['*희망 일수'];
  const targetDays = targetDaysProp?.number || 30;

  const endDateProp = props['*목표 종료일'];
  let endDate = '';
  if (endDateProp?.formula?.date) {
    endDate = endDateProp.formula.date.start || '';
  }

  const progressProp = props['*진행상황'];
  const progressText = progressProp?.formula?.string || '';

  const statusProp = props['상태'];
  const status = statusProp?.status?.name || '';

  const bookRelation = props['*관련 책']?.relation?.map((r: any) => r.id) || [];
  const logRelation = props['*독서 기록(관계형)']?.relation?.map((r: any) => r.id) || [];
  const insightRelation = props['3️⃣ 문장수집 DB']?.relation?.map((r: any) => r.id) || [];

  return {
    id: page.id,
    title,
    startDate,
    targetDays,
    endDate,
    progressText,
    status,
    bookIds: bookRelation,
    logIds: logRelation,
    insightIds: insightRelation,
  };
}

/**
 * 기록 날짜(YYYY-MM-DD)에 가장 알맞은 챌린지 ID를 결정
 * - preferredChallengeId가 전달되면 해당 챌린지 기간(startDate~endDate)에 날짜가 포함되는지 먼저 검증
 * - 기간 밖이거나 지정되지 않았으면 기록 날짜의 연·월 챌린지를 조회/자동 생성해 반환
 */
export async function resolveChallengeIdForDate(
  dateStr?: string,
  preferredChallengeId?: string
): Promise<string> {
  const { normalizedDate } = extractYearMonth(dateStr);

  if (preferredChallengeId) {
    try {
      const page = (await notion.pages.retrieve({ page_id: preferredChallengeId })) as any;
      const ch = parseChallengePage(page);
      if (ch.startDate) {
        const start = ch.startDate.slice(0, 10);
        let end = ch.endDate ? ch.endDate.slice(0, 10) : '';
        if (!end) {
          const [sy, sm, sd] = start.split('-').map(Number);
          const dt = new Date(Date.UTC(sy, sm - 1, sd + Math.max(1, ch.targetDays || 30) - 1));
          end = dt.toISOString().slice(0, 10);
        }
        if (normalizedDate >= start && normalizedDate <= end) {
          return ch.id;
        }
      }
    } catch {
      // 조회 실패 시 날짜 기반 챌린지 자동 매핑으로 폴백
    }
  }

  const autoChallenge = await getOrCreateChallengeByDate(normalizedDate);
  return autoChallenge.id;
}
