/**
 * 美濃市健康文化交流センター 会議室予約システム
 * ============================================
 * アプリ全体で共有する定数・ユーティリティ・Web アプリのエントリポイント。
 *
 * 設計方針（時間枠ファースト × 区分制）:
 *   施設の実運用に合わせ、予約単位は「時間刻み」ではなく「区分（午前/午後/夜間 など）」。
 *   利用者はまず「日付」と「区分」を選ぶ。
 *   システムはその区分（時間帯）で空いている部屋だけを返し、
 *   利用者は空き部屋の中から選んで予約を確定する。
 *   （部屋を先に選ぶ方式は採用しない）
 *
 *   二重予約防止は「区分が表す時間帯の重なり判定（時刻ベース）」で行う。
 *   例: 終日(9:00-21:30)予約があれば 午前/午後/夜間 すべてが埋まる。
 *       午前・午後(9:00-17:00)予約は 午前 と 午後 を埋めるが 夜間 は空く。
 */

// ===== 施設情報（README・画面フッターと共有） =====

var FACILITY = {
  name: '美濃市健康文化交流センター',
  manager: '株式会社技研サービス（指定管理者）',
  zip: '〒501-3722',
  address: '岐阜県美濃市常盤町4110番地',
  tel: '0575-33-5010',
  fax: '0575-33-5015'
};
/** 旧コードとの互換のため施設名も単体で保持 */
var FACILITY_NAME = FACILITY.name;

// ===== 営業時間・休館日（運用に合わせてここを変更する） =====

/** タイムゾーン（appsscript.json と必ず揃える） */
var TIMEZONE = 'Asia/Tokyo';

/** 開館時刻 "HH:mm" */
var OPEN_TIME = '09:00';

/** 閉館時刻 "HH:mm" */
var CLOSE_TIME = '21:30';

/**
 * 年末年始の休館期間（毎年）。{month, day} で月日のみ指定。
 * 12/29〜翌1/3。臨時休館（清掃・点検）は別途スプレッドシート等で運用想定。
 */
var YEAR_END_CLOSED = { fromMonth: 12, fromDay: 29, toMonth: 1, toDay: 3 };

/**
 * 予約可能期間（参考: 公式は利用月の3ヵ月前の初日〜前日、多目的ホールは6ヵ月前〜7日前）。
 * ここでは簡易に「何日先まで予約可能か」を部屋種別ごとに定数化する（変更容易）。
 * 0 を指定すると上限チェックを無効化。
 */
var RESERVABLE_DAYS_AHEAD = {
  hall: 180,    // 多目的ホール（約6ヵ月）
  default: 90   // その他（約3ヵ月）
};

// ===== 予約区分（最重要・区分制の核） =====

/**
 * 予約単位となる区分。start/end は区分が占有する時間帯（重なり判定・カレンダー登録に使用）。
 * 順序は UI の表示順。
 */
var PERIODS = [
  { id: 'AM',       label: '午前',       start: '09:00', end: '12:00' },
  { id: 'PM',       label: '午後',       start: '13:00', end: '17:00' },
  { id: 'NIGHT',    label: '夜間',       start: '18:00', end: '21:30' },
  { id: 'AM_PM',    label: '午前・午後', start: '09:00', end: '17:00' },
  { id: 'PM_NIGHT', label: '午後・夜間', start: '13:00', end: '21:30' },
  { id: 'ALLDAY',   label: '終日',       start: '09:00', end: '21:30' }
];

/** 区分 id から区分定義を取得。 */
function getPeriod_(id) {
  for (var i = 0; i < PERIODS.length; i++) {
    if (PERIODS[i].id === id) return PERIODS[i];
  }
  return null;
}

// ===== 部屋マスタ（実データ） =====
// periodBased=false の部屋は区分制になじまないため、区分予約フローには載せない。
// imageUrl: 貸館の写真URL（任意）。空文字の場合はUI側でプレースホルダー表示にフォールバックする。
//   実画像（公開URL／GoogleドライブのlhX形式等）または base64 データURI を設定すると施設一覧カードに表示される。
//   GAS の HtmlService はローカル相対画像を配信できないため、全9室とも base64 データURI を採用し、
//   長大な文字列は ImageData.gs の定数に分離している。各定数と原本/最適化画像の対応は以下のとおり。
//   写真枠は全室共通の 4:3＋object-fit:cover のため、各画像のアスペクト比に依らず同一サイズで表示される。
//     多目的ホール       … IMAGE_MULTIPURPOSE_HALL（原本 images/multipurpose-hall.png、base64約171KB）
//     小会議室1          … IMAGE_SMALL_MEETING_1（原本 images/small-meeting-1.png → images/optimized/small-meeting-1.jpg）
//     小会議室2          … IMAGE_SMALL_MEETING_2（原本 images/small-meeting-2.png → images/optimized/small-meeting-2.jpg）
//     会議室1（1階）     … IMAGE_MEETING_1（原本 images/meeting-1.png → images/optimized/meeting-1.jpg）
//     会議室2（2階）     … IMAGE_MEETING_2（原本 images/meeting-2.png → images/optimized/meeting-2.jpg）
//     会議室3（2階）     … IMAGE_MEETING_3（原本 images/meeting-3.png → images/optimized/meeting-3.jpg）
//     多目的室           … IMAGE_MULTIPURPOSE_ROOM（原本 images/multipurpose-room.png → images/optimized/multipurpose-room.jpg）
//     健康スタジオ       … IMAGE_HEALTH_STUDIO（原本 images/health-studio.png → images/optimized/health-studio.jpg）
//     クッキングスタジオ … IMAGE_COOKING_STUDIO（原本 images/cooking-studio.png → images/optimized/cooking-studio.jpg）
//   上記8室（小会議室1〜クッキングスタジオ）は原本PNG（約380〜460KB）を横幅最大1000px・JPEG品質75で
//   再エンコードして大幅に軽量化（最適化後 約27〜40KB／base64化で 約36〜52KB）し、base64 埋め込みを採用した。
//   これにより Google Drive 公開URL等の外部手順は不要で、GAS単体で全9室の写真が表示される。
var ROOM_MASTER = [
  { id: 'R_HALL',   name: '多目的ホール',       capacity: 285, note: 'コンサート・発表会・講演会向け', periodBased: true,  imageUrl: IMAGE_MULTIPURPOSE_HALL },
  { id: 'R_MTGS1',  name: '小会議室1',          capacity: 12,  note: '多目的ホール楽屋兼用。小会議室1+2を連結利用可', periodBased: true,  imageUrl: IMAGE_SMALL_MEETING_1 },
  { id: 'R_MTGS2',  name: '小会議室2',          capacity: 12,  note: '小会議室1+2を連結利用可', periodBased: true,  imageUrl: IMAGE_SMALL_MEETING_2 },
  { id: 'R_MTG1',   name: '会議室1（1階）',     capacity: 27,  note: 'じゅうたん敷き', periodBased: true,  imageUrl: IMAGE_MEETING_1 },
  { id: 'R_MTG2',   name: '会議室2（2階）',     capacity: 36,  note: '会議室2+3を連結して大会議室利用可', periodBased: true,  imageUrl: IMAGE_MEETING_2 },
  { id: 'R_MTG3',   name: '会議室3（2階）',     capacity: 36,  note: '会議室2+3を連結して大会議室利用可', periodBased: true,  imageUrl: IMAGE_MEETING_3 },
  { id: 'R_MULTI',  name: '多目的室',           capacity: 33,  note: '土足不可', periodBased: true,  imageUrl: IMAGE_MULTIPURPOSE_ROOM },
  { id: 'R_STUDIO', name: '健康スタジオ',       capacity: 40,  note: '土足不可（専用シューズ）', periodBased: true,  imageUrl: IMAGE_HEALTH_STUDIO },
  { id: 'R_COOK',   name: 'クッキングスタジオ', capacity: 36,  note: '調理器具完備、土足不可', periodBased: true,  imageUrl: IMAGE_COOKING_STUDIO }
];

// ===== 料金表（税込・実データ） =====
/**
 * 各部屋の区分別料金。多目的ホールのみ平日/土日祝で異なるため holiday を別途持つ。
 * holiday 未定義の部屋は weekday と同額。extension=延長1時間、hvac=冷暖房1時間。
 * 料金は改定の可能性あり。本番投入前に窓口(0575-33-5010)で要確認。
 */
var PRICING = {
  'R_HALL': {
    weekday: { AM: 4400, PM: 5500, NIGHT: 5500, AM_PM: 9900, PM_NIGHT: 11000, ALLDAY: 15400 },
    holiday: { AM: 5500, PM: 6600, NIGHT: 6600, AM_PM: 12100, PM_NIGHT: 13200, ALLDAY: 18700 },
    extensionWeekday: 1210, extensionHoliday: 1430, hvac: 2200
  },
  'R_MTGS1': { weekday: { AM: 220, PM: 330, NIGHT: 330, AM_PM: 550, PM_NIGHT: 660, ALLDAY: 880 }, extension: 110, hvac: 110 },
  'R_MTGS2': { weekday: { AM: 220, PM: 330, NIGHT: 330, AM_PM: 550, PM_NIGHT: 660, ALLDAY: 880 }, extension: 110, hvac: 110 },
  'R_MTG1':  { weekday: { AM: 440, PM: 550, NIGHT: 550, AM_PM: 990, PM_NIGHT: 1100, ALLDAY: 1540 }, extension: 110, hvac: 110 },
  'R_MTG2':  { weekday: { AM: 330, PM: 440, NIGHT: 440, AM_PM: 770, PM_NIGHT: 880, ALLDAY: 1210 }, extension: 110, hvac: 110 },
  'R_MTG3':  { weekday: { AM: 330, PM: 440, NIGHT: 440, AM_PM: 770, PM_NIGHT: 880, ALLDAY: 1210 }, extension: 110, hvac: 110 },
  'R_MULTI': { weekday: { AM: 330, PM: 440, NIGHT: 440, AM_PM: 770, PM_NIGHT: 880, ALLDAY: 1210 }, extension: 110, hvac: 110 },
  'R_STUDIO':{ weekday: { AM: 1100, PM: 1430, NIGHT: 1430, AM_PM: 2530, PM_NIGHT: 2860, ALLDAY: 3960 }, extension: 330, hvac: 220 },
  'R_COOK':  { weekday: { AM: 1870, PM: 2420, NIGHT: 2420, AM_PM: 4290, PM_NIGHT: 4840, ALLDAY: 6710 }, extension: 550, hvac: 330 }
  // シャワー室は 110円/30分（30分単位・窓口対応）。区分制ではないため区分別料金表には生成せず、
  // 利用料金ページの注記（その他の料金・注記）に静的表示する。施設一覧・画像には載せない。
};

// ===== 附属設備（有料・別料金） =====
/**
 * 「利用料金と設備一覧」ページの附属設備料金表で表示するデータ。
 * 列構成は「分類 / 品名 / 数量 / 料金」。表示は renderEquipment() が担当する。
 *
 * 構造:
 *   category … 分類名（rowspan で結合表示）
 *   groups   … その分類に属する料金グループの配列
 *     group.price     … 料金文字列（例 '500円' / '一式 3,000円'）
 *     group.priceNote … 料金セルの補足（例 '（操作卓の使用を含む）'）任意
 *     group.items     … その料金でまとまる品目の配列（複数なら料金セルを rowspan 結合）
 *       item.name … 品名
 *       item.qty  … 数量
 *
 * 金額は窓口掲示の料金表（添付資料）に基づく。改定の可能性があるため
 * 最新の金額・在庫は窓口(0575-33-5010)で確認する運用。
 */
var EQUIPMENT = [
  {
    category: '舞台',
    groups: [
      { price: '500円', items: [{ name: '演台',   qty: '1台' }] },
      { price: '200円', items: [{ name: '司会台', qty: '1台' }] },
      { price: '100円', items: [{ name: '花台',   qty: '1台' }] }
    ]
  },
  {
    category: '照明',
    groups: [
      {
        price: '一式 3,000円',
        priceNote: '（操作卓の使用を含む）',
        items: [
          { name: 'ボーダーライト',                       qty: '1列' },
          { name: 'サスペンションライト',                 qty: '1列' },
          { name: 'アッパーホリゾントライト',             qty: '1列' },
          { name: 'ローホリゾントライト',                 qty: '1列' },
          { name: 'フォロースポットライト（ピンスポット）', qty: '2台' },
          { name: 'カッタースポットライト（天井据付）',     qty: '2台' },
          { name: 'シーリングライト（LEDスポット）（天井据付）', qty: '7台' }
        ]
      }
    ]
  },
  {
    category: '音響・その他',
    groups: [
      { price: '500円', items: [{ name: 'マイクロフォン（ダイナミック、ワイヤレス）（スタンド付）', qty: '1本・セット' }] },
      {
        price: '一式 2,000円',
        priceNote: '（操作卓の使用を含む）',
        items: [
          { name: 'マイクロフォン（ダイナミック）',         qty: '4本' },
          { name: 'マイクロフォン（ワイヤレス・ハンド形）', qty: '4本' },
          { name: 'マイクロフォン（ワイヤレス・タイピン形）', qty: '2本' },
          { name: 'マイクスタンド（床上型、卓上型）',       qty: '各2台' },
          { name: 'ステージスピーカー（スタンド付）',       qty: '2台' }
        ]
      },
      { price: '3,000円', items: [{ name: 'グランドピアノ(YAMAHA S6)',                  qty: '1台' }] },
      { price: '500円',   items: [{ name: 'トランシーバー（コントロールマイク付）',      qty: '5台' }] },
      { price: '1,000円', items: [{ name: 'プロジェクタ（多目的ホール用）（スクリーンを含む）', qty: '1台' }] },
      { price: '500円',   items: [{ name: 'プロジェクタ（会議室用）',                    qty: '1台' }] },
      { price: '500円',   items: [{ name: '移動式アンプセット',                          qty: '1台' }] },
      { price: '500円',   items: [{ name: 'モニターテレビ',                              qty: '1台' }] }
    ]
  }
];

// ===== スプレッドシート（DB）構造の定義 =====

/** 会議室マスタのシート名 */
var SHEET_ROOMS = 'Rooms';

/** 予約レコードのシート名 */
var SHEET_RESERVATIONS = 'Reservations';

/** 会議室マスタの列（1 始まり） */
var ROOM_COL = {
  ID: 1,            // 部屋 ID（例: R_HALL）
  NAME: 2,          // 部屋名
  CAPACITY: 3,      // 定員
  NOTE: 4,          // 備考
  PERIOD_BASED: 5,  // 区分予約の対象か（TRUE/FALSE）
  ACTIVE: 6         // 有効フラグ（TRUE/FALSE）
};

/**
 * 予約レコードの列（1 始まり）。
 * 申込者情報は確定フォームの 7 項目（お名前（団体名）／住所／連絡先電話番号／
 * メールアドレス／行事名／内容／予定参加人数）をこの順で保持する。
 */
var RES_COL = {
  ID: 1,            // 予約 ID（UUID）
  ROOM_ID: 2,       // 部屋 ID
  ROOM_NAME: 3,     // 部屋名（表示用にコピー保持）
  DATE: 4,          // 利用日 "yyyy-MM-dd"
  PERIOD: 5,        // 区分 id（AM / PM / NIGHT / AM_PM / PM_NIGHT / ALLDAY）
  PERIOD_LABEL: 6,  // 区分の表示名
  START: 7,         // 開始 "HH:mm"（区分から導出）
  END: 8,           // 終了 "HH:mm"（区分から導出）
  NAME: 9,          // お名前（団体名）
  ADDRESS: 10,      // 住所
  PHONE: 11,        // 連絡先電話番号
  EMAIL: 12,        // メールアドレス
  EVENT_NAME: 13,   // 行事名
  CONTENT: 14,      // 内容
  ATTENDEES: 15,    // 予定参加人数（正の整数）
  PRICE: 16,        // 概算料金（税込・基本料金のみ）
  STATUS: 17,       // 状態 confirmed / cancelled
  CANCEL_TOKEN: 18, // キャンセル用トークン（推測困難）
  EVENT_ID: 19,     // Google カレンダーのイベント ID
  CREATED_AT: 20,   // 作成日時 ISO
  CANCELLED_AT: 21, // キャンセル日時 ISO
  EXT_FRONT: 22,    // 前延長（時間・0=なし）
  EXT_BACK: 23,     // 後延長（時間・0=なし）
  HVAC: 24,         // 冷暖房費区分（使用する/使用しない/当日決める）
  ADMISSION_CHARGED: 25, // 入場料徴収有無（徴収する/徴収しない）
  ADMISSION_FEE: 26,     // 入場料額（円・徴収しない時は 0）
  ADMISSION_SURCHARGE: 27, // 入場料割増額（円・基本区分料金 × 0.5 or 1.0）
  TOTAL: 28         // 概算合計（税込・基本＋延長＋冷暖房＋入場料割増。当日決める時は冷暖房を除く）
};

/** 冷暖房費の選択肢（コードと表示ラベル） */
var HVAC_MODE_LABELS = {
  use: '使用する',
  none: '使用しない',
  onsite: '当日決める'
};

/**
 * 延長の上限時間（1区分あたり前/後それぞれの最大時間）。
 * 運用方針により延長は「前/後それぞれ 1 時間固定」。
 * UI のチェック＝その方向に 1 時間延長で、時間数は選べない。
 * 占有時間帯・料金算定もこの 1 時間固定に揃える。
 */
var MAX_EXTENSION_HOURS = 1;

/** 予約状態 */
var STATUS = {
  CONFIRMED: 'confirmed',
  CANCELLED: 'cancelled'
};

/** Script Properties に保存するキー */
var PROP = {
  SPREADSHEET_ID: 'SPREADSHEET_ID',   // DB スプレッドシートの ID
  CALENDAR_ID: 'CALENDAR_ID',         // 会議室共通カレンダーの ID
  ADMIN_ID: 'ADMIN_ID',               // 管理画面ログインID（既定値は setup() で投入）
  ADMIN_PASS: 'ADMIN_PASS',           // 管理画面ログインパスワード（同上）
  ADMIN_TOKEN_SECRET: 'ADMIN_TOKEN_SECRET' // 管理トークン署名用シークレット（自動生成）
};

/**
 * 管理画面ログインの既定資格情報。
 * 本番では必ず Script Properties（ADMIN_ID / ADMIN_PASS）を変更すること（README 参照）。
 * これらの定数はあくまで未設定時の初期値で、パスワードはクライアントには配信しない
 * （照合はサーバー側 verifyAdmin_ でのみ行う）。
 */
var DEFAULT_ADMIN_ID = 'admin5010';
var DEFAULT_ADMIN_PASS = 'user5010';

/** 管理トークンの有効期間（ミリ秒）。期限切れ後は再ログインが必要。 */
var ADMIN_TOKEN_TTL_MS = 30 * 60 * 1000; // 30分

// ===== Web アプリのエントリポイント =====

/**
 * Web アプリの GET ハンドラ。
 * - 通常アクセス: 予約 UI（Index.html）を返す。
 * - ?action=cancel&token=... : キャンセル処理を実行し結果ページを返す。
 */
function doGet(e) {
  var params = (e && e.parameter) ? e.parameter : {};

  if (params.action === 'cancel') {
    return renderCancelPage_(params.token);
  }

  var template = HtmlService.createTemplateFromFile('Index');
  template.config = {
    facility: FACILITY,
    openTime: OPEN_TIME,
    closeTime: CLOSE_TIME,
    periods: PERIODS,
    rooms: buildRoomCatalog_(),
    priceTable: buildFullPriceTable_(),
    equipment: EQUIPMENT,
    // ?admin=1 で初期表示を管理画面にする導線（将来、管理ビューを別デプロイ／認証へ
    // 分離しやすくするためのフラグ。アクセス制御自体は別途必要。README 参照）。
    openAdmin: (params.admin === '1' || params.admin === 'true')
  };
  return template
    .evaluate()
    .setTitle(FACILITY.name + '施設予約サイト')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/**
 * HTML テンプレートから別ファイル（CSS/JS）を取り込むためのヘルパ。
 * Index.html 内で <?!= include('Styles') ?> のように呼ぶ。
 */
function include(filename) {
  return HtmlService.createHtmlOutputFromFile(filename).getContent();
}

// ===== 時刻ユーティリティ =====

/** "HH:mm" を 0 時からの経過分に変換する。不正なら null。 */
function toMinutes_(hhmm) {
  if (typeof hhmm !== 'string') return null;
  var m = hhmm.match(/^([0-9]{1,2}):([0-9]{2})$/);
  if (!m) return null;
  var h = parseInt(m[1], 10);
  var min = parseInt(m[2], 10);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

/**
 * 2 つの時間帯が重なるか判定する（部分重複・包含も含む）。
 * 端が接するだけ（aEnd == bStart）は重ならないと見なす。引数はすべて経過分。
 */
function isOverlapping_(aStart, aEnd, bStart, bEnd) {
  return aStart < bEnd && bStart < aEnd;
}

/**
 * 予約の「延長込み占有時間帯」を経過分 [start, end] で返す。
 * 占有 = [区分開始 −（前延長なら1時間）, 区分終了 +（後延長なら1時間）]。
 * 延長は前後それぞれ最大1時間固定（sanitizeHours_ で 0/1 に正規化）。
 * 二重予約防止（searchAvailableRooms / createReservation）で共通利用する。
 * @param {string} periodId
 * @param {number} frontHours - 前延長（0 または 1）
 * @param {number} backHours - 後延長（0 または 1）
 * @return {{start:number,end:number}|null}
 */
function occupiedRange_(periodId, frontHours, backHours) {
  var period = getPeriod_(periodId);
  if (!period) return null;
  var s = toMinutes_(period.start);
  var e = toMinutes_(period.end);
  if (s == null || e == null) return null;
  return {
    start: s - sanitizeHours_(frontHours) * 60,
    end: e + sanitizeHours_(backHours) * 60
  };
}

/**
 * 区分開始/終了（経過分）と前後延長から占有時間帯を組み立てる。
 * 既存予約（START/END を保持）の占有判定に使用する。
 * @return {{start:number,end:number}|null}
 */
function occupiedRangeFromTimes_(startMin, endMin, frontHours, backHours) {
  if (startMin == null || endMin == null) return null;
  return {
    start: startMin - sanitizeHours_(frontHours) * 60,
    end: endMin + sanitizeHours_(backHours) * 60
  };
}

/**
 * 営業時間（開館/閉館）境界による延長可否を判定する。
 * 区分名のハードコードはせず、区分の開始/終了時刻と OPEN_TIME/CLOSE_TIME の
 * 比較だけで算出する（時刻ベース判定）。
 *   - 前延長: 区分の開始時刻が開館時刻と同じ（＝1時間前延長すると開館前になる）なら不可。
 *   - 後延長: 区分の終了時刻が閉館時刻と同じ（＝1時間後延長すると閉館後になる）なら不可。
 * 該当: 前延長不可 = 午前 / 午前・午後 / 終日（いずれも 9:00 開始）。
 *       後延長不可 = 夜間 / 午後・夜間 / 終日（いずれも 21:30 終了）。
 * @param {string} periodId
 * @return {{front:boolean, back:boolean}} 各方向が営業時間的に延長可能か
 */
function businessHoursExtension_(periodId) {
  var period = getPeriod_(periodId);
  var openMin = toMinutes_(OPEN_TIME);
  var closeMin = toMinutes_(CLOSE_TIME);
  if (!period || openMin == null || closeMin == null) {
    return { front: false, back: false };
  }
  var startMin = toMinutes_(period.start);
  var endMin = toMinutes_(period.end);
  return {
    // 開始が開館より後（＝前に余裕がある）なら前延長可。開館と同時刻なら不可。
    front: (startMin != null) && (startMin > openMin),
    // 終了が閉館より前（＝後に余裕がある）なら後延長可。閉館と同時刻なら不可。
    back: (endMin != null) && (endMin < closeMin)
  };
}

/**
 * "yyyy-MM-dd" + "HH:mm" を Asia/Tokyo の Date に変換する。
 * カレンダー登録・過去日時判定に使用。
 */
function toDate_(dateStr, hhmm) {
  var parts = String(dateStr).split('-');
  var tm = hhmm.split(':');
  return new Date(
    parseInt(parts[0], 10),
    parseInt(parts[1], 10) - 1,
    parseInt(parts[2], 10),
    parseInt(tm[0], 10),
    parseInt(tm[1], 10),
    0
  );
}

/** "yyyy-MM-dd" の妥当性チェック（実在日かどうかも見る）。 */
function isValidDateStr_(dateStr) {
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(String(dateStr))) return false;
  var p = dateStr.split('-');
  var y = parseInt(p[0], 10), m = parseInt(p[1], 10), d = parseInt(p[2], 10);
  var dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && (dt.getMonth() + 1) === m && dt.getDate() === d;
}

/**
 * 年末年始（12/29〜1/3）の休館日かどうか。
 * 臨時休館はここでは扱わない（運用で別管理）。
 */
function isClosedDay_(dateStr) {
  var p = dateStr.split('-');
  var m = parseInt(p[1], 10), d = parseInt(p[2], 10);
  // 12/29〜12/31
  if (m === YEAR_END_CLOSED.fromMonth && d >= YEAR_END_CLOSED.fromDay) return true;
  // 1/1〜1/3
  if (m === YEAR_END_CLOSED.toMonth && d <= YEAR_END_CLOSED.toDay) return true;
  return false;
}

/**
 * 土日祝かどうか（多目的ホールの料金区分に使用）。
 * 祝日は日本の祝日カレンダーを参照。失敗時は土日のみで判定。
 */
function isHolidayOrWeekend_(dateStr) {
  var d = toDate_(dateStr, '12:00');
  var dow = d.getDay();
  if (dow === 0 || dow === 6) return true; // 日・土
  try {
    var cal = CalendarApp.getCalendarById('ja.japanese#holiday@group.v.calendar.google.com');
    if (cal) {
      var events = cal.getEventsForDay(d);
      if (events && events.length > 0) return true;
    }
  } catch (e) {
    // 祝日カレンダー参照不可。土日判定のみで継続。
  }
  return false;
}

/**
 * 料金（基本料金・税込）を算出する。算出不可なら null。
 * @param {string} roomId
 * @param {string} periodId
 * @param {string} dateStr - 平日/土日祝の判定に使用
 */
function computePrice_(roomId, periodId, dateStr) {
  var p = PRICING[roomId];
  if (!p) return null;
  var useHoliday = p.holiday && isHolidayOrWeekend_(dateStr);
  var table = useHoliday ? p.holiday : p.weekday;
  var price = table ? table[periodId] : null;
  return (typeof price === 'number') ? price : null;
}

// ===== 延長料金・冷暖房費の算定（PRICING を参照し重複ハードコードを避ける） =====

/**
 * 延長 1 時間あたりの単価を返す（算出不可なら null）。
 * 多目的ホールのみ平日/土日祝で延長単価が異なる（extensionWeekday/extensionHoliday）。
 * @param {string} roomId
 * @param {string} dateStr - 平日/土日祝の判定に使用
 */
function computeExtensionUnit_(roomId, dateStr) {
  var p = PRICING[roomId];
  if (!p) return null;
  if (p.holiday) {
    return isHolidayOrWeekend_(dateStr) ? p.extensionHoliday : p.extensionWeekday;
  }
  return (typeof p.extension === 'number') ? p.extension : null;
}

/** 冷暖房 1 時間あたりの単価を返す（算出不可なら null）。 */
function computeHvacUnit_(roomId) {
  var p = PRICING[roomId];
  if (!p) return null;
  return (typeof p.hvac === 'number') ? p.hvac : null;
}

/** 区分の利用時間を「時間（端数切り上げ）」で返す。冷暖房費の算定に使用。 */
function periodHoursCeil_(period) {
  if (!period) return 0;
  var mins = toMinutes_(period.end) - toMinutes_(period.start);
  if (!(mins > 0)) return 0;
  return Math.ceil(mins / 60);
}

/** 延長時間を 0〜MAX_EXTENSION_HOURS の整数に正規化する。 */
function sanitizeHours_(v) {
  var n = parseInt(v, 10);
  if (isNaN(n) || n < 0) return 0;
  if (n > MAX_EXTENSION_HOURS) return MAX_EXTENSION_HOURS;
  return n;
}

/** 冷暖房区分コードを use/none/onsite に正規化する。 */
function normalizeHvacMode_(v) {
  v = String(v || 'none');
  return (v === 'use' || v === 'none' || v === 'onsite') ? v : 'none';
}

/** 入場料の徴収有無を真偽に正規化する（'charge'/true/'true'/'1' を徴収すると見なす）。 */
function normalizeAdmissionCharged_(v) {
  return v === true || v === 1 || v === '1' || v === 'true' || v === 'yes' || v === 'charge';
}

/** 入場料額を正の整数に正規化する。正の整数でなければ null。 */
function sanitizeAdmissionFee_(v) {
  var s = String(v == null ? '' : v).trim();
  if (!/^[0-9]+$/.test(s)) return null;
  var n = parseInt(s, 10);
  return (n >= 1) ? n : null;
}

/**
 * 入場料割増額を算定する。
 * 「当該料金」の基準は施設の区分利用料金（＝基本料金）とする。公式の「附属設備を除く」に倣い、
 * 附属設備はもちろん、延長料金・冷暖房費も割増の対象に含めない（基本の区分料金にのみ割増を掛ける）。
 * 割増率: 入場料が 3,000 円以下なら 0.5、3,001 円以上なら 1.0。
 * @param {number} base - 基本区分料金（割増の基準）
 * @param {boolean} admissionCharged - 入場料を徴収するか
 * @param {number|null} admissionFee - 入場料額（円）
 * @return {number} 割増額（徴収しない/未入力/基準不明なら 0）
 */
function computeAdmissionSurcharge_(base, admissionCharged, admissionFee) {
  if (!admissionCharged) return 0;
  if (typeof base !== 'number') return 0;
  var fee = (typeof admissionFee === 'number') ? admissionFee : parseInt(admissionFee, 10);
  if (isNaN(fee) || fee <= 0) return 0;
  var rate = (fee <= 3000) ? 0.5 : 1.0;
  return Math.round(base * rate);
}

/**
 * 延長料金・冷暖房費を含む料金内訳を算定する（料金概算の正本ロジック）。
 *
 * 算定ルール（画面・メール・カレンダーに明記する）:
 *   - 延長料金 = 延長単価 × （前延長時間 ＋ 後延長時間）。1 時間単位。
 *   - 冷暖房費 = 冷暖房単価 × 算定時間。「使用する」の場合のみ加算。
 *       算定時間 = 区分の利用時間（端数切り上げ）＋ 延長時間。
 *   - 「当日決める」は概算には含めず、別途（当日決定）として扱う。
 *   - 入場料割増 = 基本区分料金 ×（入場料3,000円以下なら0.5／3,001円以上なら1.0）。
 *       「入場料を徴収する」かつ金額入力時のみ加算。基準は基本区分料金のみ（延長・冷暖房・附属設備は対象外）。
 *   - 概算合計 = 基本料金 ＋ 延長料金 ＋ 冷暖房費（使用する時のみ）＋ 入場料割増。
 *
 * @param {string} roomId
 * @param {string} periodId
 * @param {string} dateStr
 * @param {{frontHours,backHours,hvac,admissionCharged,admissionFee}} extras
 * @return {Object} 料金内訳
 */
function computeExtrasBreakdown_(roomId, periodId, dateStr, extras) {
  extras = extras || {};
  var base = computePrice_(roomId, periodId, dateStr);
  var extUnit = computeExtensionUnit_(roomId, dateStr);
  var hvacUnit = computeHvacUnit_(roomId);
  var period = getPeriod_(periodId);

  var frontHours = sanitizeHours_(extras.frontHours);
  var backHours = sanitizeHours_(extras.backHours);
  var extHours = frontHours + backHours;
  var extCost = (extUnit != null) ? extUnit * extHours : 0;

  var periodH = periodHoursCeil_(period);
  var hvacMode = normalizeHvacMode_(extras.hvac);
  var hvacHours = periodH + extHours;
  var hvacCost = (hvacMode === 'use' && hvacUnit != null) ? hvacUnit * hvacHours : 0;

  // 入場料割増（基準＝基本区分料金のみ。延長・冷暖房・附属設備は対象外）。
  var admissionCharged = normalizeAdmissionCharged_(extras.admissionCharged);
  var admissionFee = sanitizeAdmissionFee_(extras.admissionFee);
  var admissionRate = (admissionCharged && admissionFee != null)
    ? (admissionFee <= 3000 ? 0.5 : 1.0) : 0;
  var admissionSurcharge = computeAdmissionSurcharge_(base, admissionCharged, admissionFee);

  var total = (typeof base === 'number' ? base : 0) + extCost +
    (hvacMode === 'use' ? hvacCost : 0) + admissionSurcharge;

  return {
    base: base,
    extUnit: extUnit,
    hvacUnit: hvacUnit,
    frontHours: frontHours,
    backHours: backHours,
    extHours: extHours,
    extCost: extCost,
    periodH: periodH,
    hvacMode: hvacMode,
    hvacModeLabel: HVAC_MODE_LABELS[hvacMode],
    hvacHours: hvacHours,
    hvacCost: hvacCost,
    admissionCharged: admissionCharged,
    admissionFee: (admissionFee != null ? admissionFee : 0),
    admissionRate: admissionRate,
    admissionSurcharge: admissionSurcharge,
    total: total
  };
}

/** 数値を "1,234円" の形式に整形する（非数値は "—"）。メール・カレンダー本文用。 */
function yenStr_(v) {
  return (typeof v === 'number') ? (v.toLocaleString() + '円') : '—';
}

/**
 * 施設一覧（情報表示用）のカタログを ROOM_MASTER から構築する。
 * 予約フロー前段の「施設一覧」セクションが UI から参照する（料金は表示しない）。
 * @return {Array<{id,name,capacity,note,periodBased,imageUrl}>}
 */
function buildRoomCatalog_() {
  return ROOM_MASTER.map(function (room) {
    return {
      id: room.id,
      name: room.name,
      capacity: room.capacity,
      note: room.note,
      periodBased: room.periodBased,
      imageUrl: room.imageUrl || ''
    };
  });
}

/**
 * 利用料金ページ用の全施設料金表を PRICING / ROOM_MASTER / PERIODS から構築する。
 * 重複ハードコードを避け、既存定義のみから生成する。
 * 多目的ホールは平日/土日祝で料金が異なるため 2 行（平日・土日祝）に分けて返す。
 * @return {{periods:Array<{id,label,time}>, rows:Array<{room,cells:Array<number|null>,extension:(number|null),hvac:(number|null)}>}}
 */
function buildFullPriceTable_() {
  var periodCols = PERIODS.map(function (p) {
    return { id: p.id, label: p.label, time: p.start + '〜' + p.end };
  });

  function priceRow(label, table, extension, hvac) {
    var cells = periodCols.map(function (c) {
      var v = table ? table[c.id] : null;
      return (typeof v === 'number') ? v : null;
    });
    return {
      room: label,
      cells: cells,
      extension: (typeof extension === 'number') ? extension : null,
      hvac: (typeof hvac === 'number') ? hvac : null
    };
  }

  var rows = [];
  ROOM_MASTER.forEach(function (room) {
    var p = PRICING[room.id];
    if (!p || !p.weekday) return; // 区分別料金が未設定の部屋は表に載せない
    if (p.holiday) {
      rows.push(priceRow(room.name + '（平日）', p.weekday, p.extensionWeekday, p.hvac));
      rows.push(priceRow(room.name + '（土日祝）', p.holiday, p.extensionHoliday, p.hvac));
    } else {
      rows.push(priceRow(room.name, p.weekday, p.extension, p.hvac));
    }
  });

  return { periods: periodCols, rows: rows };
}

/**
 * 利用料金表を UI から取得するためのサーバー関数。
 * テンプレート埋め込み（doGet の config.priceTable）と同じデータを返す予備口。
 * @return {Object}
 */
function getFullPriceTable() {
  return buildFullPriceTable_();
}

/**
 * 施設一覧（全室カタログ）を UI から取得するためのサーバー関数。
 * テンプレート埋め込み（doGet の config.rooms）と同じデータを返す予備口。
 * @return {Array}
 */
function getRoomCatalog() {
  return buildRoomCatalog_();
}

// ===== 申込者情報（確定フォーム7項目）のバリデーション =====
// 確定フォームの7項目（お名前（団体名）／住所／連絡先電話番号／メールアドレス／
// 行事名／内容／予定参加人数）はすべて必須。クライアント／本体／プレビューの
// モックで同一ルールを使うため、判定ロジックはここに集約する。

/** メールアドレスの形式チェック。 */
function isValidEmail_(s) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(s || '').trim());
}

/**
 * 連絡先電話番号として妥当か判定する。
 * 数字・ハイフン・括弧・空白・先頭の + のみを許可し、数字が 10〜11 桁あること。
 */
function isValidPhone_(s) {
  var v = String(s || '').trim();
  if (!/^[0-9+\-() 　]+$/.test(v)) return false;
  var digits = v.replace(/[^0-9]/g, '');
  return digits.length >= 10 && digits.length <= 11;
}

/**
 * 予定参加人数を正の整数に正規化する。正の整数でなければ null。
 * @return {number|null}
 */
function sanitizeAttendees_(v) {
  var s = String(v == null ? '' : v).trim();
  if (!/^[0-9]+$/.test(s)) return null;
  var n = parseInt(s, 10);
  return (n >= 1) ? n : null;
}

/**
 * 推測困難なキャンセルトークンを生成する。
 * UUID（128bit）に乱数バイト列を連結し十分なエントロピーを確保する。
 */
function generateToken_() {
  var uuid = Utilities.getUuid().replace(/-/g, '');
  var bytes = [];
  for (var i = 0; i < 16; i++) {
    bytes.push(Math.floor(Math.random() * 256));
  }
  var hex = bytes.map(function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
  return uuid + hex;
}
