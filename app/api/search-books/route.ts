import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

/**
 * 카카오 ISBN 문자열(예: "1161571183 9791161571188")에서 13자리 및 10자리 ISBN을 분리 추출
 */
function extractIsbns(raw?: string): { isbn13: string; isbn10: string } {
  if (!raw) return { isbn13: '', isbn10: '' };
  const parts = String(raw).trim().split(/\s+/);
  let isbn13 = '';
  let isbn10 = '';
  for (const p of parts) {
    const clean = p.replace(/[^0-9Xx]/g, '').trim();
    if (clean.length === 13 && !isbn13) isbn13 = clean;
    else if (clean.length === 10 && !isbn10) isbn10 = clean;
  }
  return { isbn13, isbn10 };
}

/**
 * 국립중앙도서관 PAGE 문자열("267 p.", "약 640쪽 내외", "136", "320 p. : 삽도")에서 숫자 쪽수를 정밀 파싱
 */
function parsePageString(str?: string): number {
  if (!str) return 0;
  const s = String(str).trim();

  // 1. "267 p.", "640쪽", "320p", "page 350" 등 명시적 단위 매칭
  const pMatch = s.match(/(\d+)\s*(?:p|쪽|page)/i);
  if (pMatch) {
    const n = parseInt(pMatch[1], 10);
    if (n >= 10 && n <= 5000) return n;
  }

  // 2. 숫자가 단순 들어있는 경우 ("136", "312")
  const nums = s.match(/\d+/g);
  if (nums) {
    const valid = nums.map(Number).filter((n) => n >= 20 && n <= 3500);
    if (valid.length > 0) {
      // 본문 쪽수는 보통 마지막에 기재됨
      return valid[valid.length - 1];
    }
  }

  return 0;
}

/**
 * 국립중앙도서관(NL) 서지정보 API를 통해 쪽수를 3단계(ISBN13 ➔ ISBN10 ➔ 정제된 제목)로 자동 조회
 */
async function fetchTotalPagesFromNL(isbn13: string, isbn10: string, title?: string, nlKey?: string): Promise<number> {
  if (!nlKey) return 0;

  // 단일 ISBN으로 국립중앙도서관 Seoji API 호출
  const queryByIsbn = async (isbn: string): Promise<number> => {
    if (!isbn) return 0;
    try {
      const url = `https://www.nl.go.kr/seoji/SearchApi.do?cert_key=${encodeURIComponent(nlKey)}&result_style=json&page_no=1&page_size=5&isbn=${encodeURIComponent(isbn)}`;
      const res = await fetch(url, { next: { revalidate: 3600 } });
      if (!res.ok) return 0;

      const data = await res.json();
      const docs = data.docs || data.item || [];
      for (const d of docs) {
        const page = parsePageString(d.PAGE || d.FORM_DETAIL || d.FORM);
        if (page > 0) return page;
      }
    } catch {
      // 네트워크 일시 오류 시 다음 단계 진행
    }
    return 0;
  };

  // 1단계: 13자리 ISBN(978, 979) 우선 조회 (대부분의 신간·등록 도서)
  let pages = await queryByIsbn(isbn13);
  if (pages > 0) return pages;

  // 2단계: 10자리 ISBN 2차 조회
  pages = await queryByIsbn(isbn10);
  if (pages > 0) return pages;

  // 3단계: 부제/괄호 제거한 도서명으로 국립중앙도서관 제목 검색 폴백
  if (title) {
    try {
      const cleanTitle = title
        .replace(/\([^)]*\)|\[[^\]]*\]/g, '')
        .replace(/[:：].*$/, '')
        .trim()
        .slice(0, 30);
      if (cleanTitle.length >= 2) {
        const url = `https://www.nl.go.kr/seoji/SearchApi.do?cert_key=${encodeURIComponent(nlKey)}&result_style=json&page_no=1&page_size=5&title=${encodeURIComponent(cleanTitle)}`;
        const res = await fetch(url, { next: { revalidate: 3600 } });
        if (res.ok) {
          const data = await res.json();
          const docs = data.docs || data.item || [];
          for (const d of docs) {
            const page = parsePageString(d.PAGE || d.FORM_DETAIL || d.FORM);
            if (page > 0) return page;
          }
        }
      }
    } catch {
      // 제목 검색 오류 무시
    }
  }

  return 0;
}

/**
 * 도서관 정보나루 응답 문자열 내 HTML 엔티티 및 불필요한 태그 정리
 */
function decodeHtmlEntities(str?: string): string {
  if (!str) return '';
  return String(str)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .trim();
}

/**
 * 도서관 정보나루 저자 문자열("지은이: 홍길동", "저자: ...") 정돈
 */
function cleanAuthorString(raw?: string): string {
  if (!raw) return '';
  return String(raw)
    .replace(/^(?:지은이|저자|글|엮은이)\s*[:：]\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 도서관 정보나루(data4library.kr) JSON API 호출 헬퍼 (HTTPS 우선, TLS/연결 실패 시 HTTP 폴백)
 */
async function fetchData4LibraryJson(pathWithQuery: string): Promise<any> {
  const protocols = ['https', 'http'] as const;
  let lastError: any = null;

  for (const proto of protocols) {
    try {
      const url = `${proto}://data4library.kr/api/${pathWithQuery}`;
      const res = await fetch(url, { next: { revalidate: 3600 } });
      if (!res.ok) {
        throw new Error(`도서관 정보나루 API 통신 에러 (${res.status})`);
      }
      const data = await res.json();
      if (data?.response?.error) {
        throw new Error(`도서관 정보나루 API 오류: ${data.response.error}`);
      }
      return data;
    } catch (err: any) {
      lastError = err;
      // API 응답 자체 에러(인증키 오류 등)는 재시도하지 않고 즉시 반환
      if (err?.message?.startsWith('도서관 정보나루 API 오류:')) {
        throw err;
      }
    }
  }

  throw lastError || new Error('도서관 정보나루 API 연결 실패');
}

/**
 * 도서관 정보나루 상세 조회(srchDtlList)로 책소개(description) 조회
 */
async function fetchBookDetailFromData4Library(isbn13: string, authKey?: string): Promise<string> {
  if (!isbn13 || !authKey) return '';
  try {
    const path = `srchDtlList?authKey=${encodeURIComponent(authKey)}&isbn13=${encodeURIComponent(isbn13)}&loaninfoYN=N&format=json`;
    const data = await fetchData4LibraryJson(path);
    const rawDetail = data?.response?.detail;
    const detailList = Array.isArray(rawDetail) ? rawDetail : rawDetail ? [rawDetail] : [];
    const first = detailList[0];
    const desc = first?.book?.description || first?.description || '';
    return decodeHtmlEntities(desc);
  } catch {
    return '';
  }
}

/**
 * 도서관 정보나루 도서 검색(srchBooks) + 국립중앙도서관(NL) 쪽수 자동 매핑 하이브리드 엔진
 */
async function searchData4Library(query: string, data4LibKey: string, nlKey?: string) {
  const cleanIsbnInput = query.replace(/[-\s]/g, '');
  const isIsbn = /^[0-9Xx]{10,13}$/.test(cleanIsbnInput);

  const buildSearchPath = (mode: 'isbn13' | 'keyword' | 'title', val: string) =>
    `srchBooks?authKey=${encodeURIComponent(data4LibKey)}&${mode}=${encodeURIComponent(val)}&pageNo=1&pageSize=10&format=json`;

  let data: any;
  if (isIsbn && cleanIsbnInput.length === 13) {
    data = await fetchData4LibraryJson(buildSearchPath('isbn13', cleanIsbnInput));
  } else {
    data = await fetchData4LibraryJson(buildSearchPath('keyword', isIsbn ? cleanIsbnInput : query.trim()));
  }

  let rawDocs = data?.response?.docs;
  let docList = Array.isArray(rawDocs) ? rawDocs : rawDocs ? [rawDocs] : [];

  // 일반 검색어에서 keyword 결과가 없으면 title 파라미터로 1회 폴백 재검색
  if (docList.length === 0 && !isIsbn) {
    const fallbackData = await fetchData4LibraryJson(buildSearchPath('title', query.trim()));
    rawDocs = fallbackData?.response?.docs;
    docList = Array.isArray(rawDocs) ? rawDocs : rawDocs ? [rawDocs] : [];
  }

  return Promise.all(
    docList.map(async (entry: any) => {
      const doc = entry?.doc || entry || {};
      const { isbn13, isbn10 } = extractIsbns(doc.isbn13 || doc.set_isbn13 || '');
      const primaryIsbn = isbn13 || isbn10 || String(doc.isbn13 || '').trim();
      const title = decodeHtmlEntities(doc.bookname || '');
      const author = cleanAuthorString(decodeHtmlEntities(doc.authors || ''));
      const publisher = decodeHtmlEntities(doc.publisher || '');
      const coverUrl = String(doc.bookImageURL || '').trim();

      // 국립중앙도서관 쪽수 정밀 연동 (13자리 우선 ➔ 10자리 ➔ 제목 폴백)
      let totalPages = 0;
      if (nlKey) {
        totalPages = await fetchTotalPagesFromNL(isbn13, isbn10, title, nlKey);
      }

      return {
        externalId: primaryIsbn,
        isbn: primaryIsbn,
        isbn13,
        isbn10,
        title,
        author,
        publisher,
        totalPages,
        coverUrl,
        source: '도서관 정보나루 + 국립중앙도서관(NL)',
        description: '',
      };
    })
  );
}

// 메인 GET 핸들러
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const action = searchParams.get('action');

  const data4LibKey = process.env.DATA4LIBRARY_API_KEY;
  const nlKey = process.env.NL_API_KEY;

  // 1. 단일 도서 선택 시 국립중앙도서관 쪽수 + 도서관 정보나루 책소개(description) 병렬 조회
  if (action === 'fetch_pages') {
    const rawIsbn = searchParams.get('isbn') || '';
    const title = searchParams.get('title') || '';
    const { isbn13, isbn10 } = extractIsbns(rawIsbn);

    const [pages, description] = await Promise.all([
      nlKey ? fetchTotalPagesFromNL(isbn13, isbn10, title, nlKey) : Promise.resolve(0),
      data4LibKey && isbn13 ? fetchBookDetailFromData4Library(isbn13, data4LibKey) : Promise.resolve(''),
    ]);

    return NextResponse.json({
      ok: Boolean(nlKey || data4LibKey),
      error: !nlKey && !data4LibKey ? 'NL_API_KEY 및 DATA4LIBRARY_API_KEY 미설정' : undefined,
      pages,
      description,
    });
  }

  // 2. 도서 검색 실행
  const query = searchParams.get('query');
  const type = searchParams.get('type') || 'data4library';

  if (!query) {
    return NextResponse.json({ ok: false, error: '검색어를 입력해 주세요.' }, { status: 400 });
  }

  // 알라딘(2026.10.30 종료) / 네이버(2026.07.31 종료) / 카카오(종료 예정) 안내 및 도서관 정보나루 안전 폴백
  let notice: string | null = null;
  if (type === 'kakao') {
    notice = '카카오 도서 검색 API 지원 종료 예정에 따라 도서관 정보나루 + 국립중앙도서관 하이브리드 엔진으로 검색합니다.';
  } else if (type === 'aladin') {
    notice = '알라딘 도서 검색 Open API는 2026년 10월 30일부로 서비스가 공식 종료되었습니다. 도서관 정보나루 + 국립중앙도서관 하이브리드 엔진으로 검색합니다.';
  } else if (type === 'naver') {
    notice = '네이버 책 검색 API는 2026년 7월 31일부로 서비스가 공식 종료되었습니다. 도서관 정보나루 + 국립중앙도서관 하이브리드 엔진으로 검색합니다.';
  }

  if (!data4LibKey) {
    return NextResponse.json(
      {
        ok: false,
        error: 'DATA4LIBRARY_API_KEY 환경변수가 설정되지 않았습니다. Vercel Environment Variables 또는 .env.local에 도서관 정보나루 인증키를 등록해 주세요.',
      },
      { status: 400 }
    );
  }

  try {
    const books = await searchData4Library(query, data4LibKey, nlKey);
    return NextResponse.json({
      ok: true,
      books,
      sourceEngine: 'data4library+nl',
      notice,
    });
  } catch (error: any) {
    console.error('도서 검색 오류:', error);
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }
}
