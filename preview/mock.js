/*
 * preview/mock.js
 * =================================================================
 * ローカル目視確認（file:// で直接開く）専用のモック。
 *
 * GAS 本体（Code.gs / Reservation.gs / Calendar.gs）のサーバー関数を
 * ブラウザだけで再現するためのスタンドアロン実装です。
 *
 *  - 実データ保存（スプレッドシート）は行いません。
 *  - Google カレンダー登録・確認メール送信は行いません（スキップ）。
 *  - 予約・キャンセルの状態はブラウザの localStorage に保持します。
 *
 * 関数シグネチャ・戻り値の構造は本体に合わせています:
 *    searchAvailableRooms(dateStr, periodId)
 *        -> { ok, date, period, periodLabel, time, rooms:[{id,name,capacity,note,price}] }
 *    createReservation(form)  // form は申込者情報7項目 name/address/phone/email/eventName/content/attendees を含む
 *        -> { ok, reservation:{id,roomName,date,periodLabel,start,end,name,address,phone,email,eventName,content,attendees,price}, cancelUrl }
 *    cancelReservationByToken(token)
 *        -> { ok, message, reservation } 等
 *
 *  window.MockServer に上記関数を実装し、window.google.script.run で
 *  withSuccessHandler / withFailureHandler チェーンに対応します。
 */
(function (global) {
  'use strict';

  // ===== 施設情報（Code.gs FACILITY と同一） =====
  var FACILITY = {
    name: '美濃市健康文化交流センター',
    manager: '株式会社技研サービス（指定管理者）',
    zip: '〒501-3722',
    address: '岐阜県美濃市常盤町4110番地',
    tel: '0575-33-5010',
    fax: '0575-33-5015'
  };

  var OPEN_TIME = '09:00';
  var CLOSE_TIME = '21:30';
  var YEAR_END_CLOSED = { fromMonth: 12, fromDay: 29, toMonth: 1, toDay: 3 };

  // ===== 予約区分（Code.gs PERIODS と同一） =====
  var PERIODS = [
    { id: 'AM',       label: '午前',       start: '09:00', end: '12:00' },
    { id: 'PM',       label: '午後',       start: '13:00', end: '17:00' },
    { id: 'NIGHT',    label: '夜間',       start: '18:00', end: '21:30' },
    { id: 'AM_PM',    label: '午前・午後', start: '09:00', end: '17:00' },
    { id: 'PM_NIGHT', label: '午後・夜間', start: '13:00', end: '21:30' },
    { id: 'ALLDAY',   label: '終日',       start: '09:00', end: '21:30' }
  ];

  // ===== 部屋マスタ（Code.gs ROOM_MASTER と同一・9室） =====
  // imageUrl: 貸館の写真URL（任意）。空文字なら UI 側でプレースホルダー表示にフォールバック（本体 Code.gs と同一構造）。
  var ROOM_MASTER = [
    { id: 'R_HALL',   name: '多目的ホール',       capacity: 285, note: 'コンサート・発表会・講演会向け', periodBased: true,  imageUrl: 'images/multipurpose-hall.png' },
    { id: 'R_MTGS1',  name: '小会議室1',          capacity: 12,  note: '多目的ホール楽屋兼用。小会議室1+2を連結利用可', periodBased: true,  imageUrl: 'images/optimized/small-meeting-1.jpg' },
    { id: 'R_MTGS2',  name: '小会議室2',          capacity: 12,  note: '小会議室1+2を連結利用可', periodBased: true,  imageUrl: 'images/optimized/small-meeting-2.jpg' },
    { id: 'R_MTG1',   name: '会議室1（1階）',     capacity: 27,  note: 'じゅうたん敷き', periodBased: true,  imageUrl: 'images/optimized/meeting-1.jpg' },
    { id: 'R_MTG2',   name: '会議室2（2階）',     capacity: 36,  note: '会議室2+3を連結して大会議室利用可', periodBased: true,  imageUrl: 'images/optimized/meeting-2.jpg' },
    { id: 'R_MTG3',   name: '会議室3（2階）',     capacity: 36,  note: '会議室2+3を連結して大会議室利用可', periodBased: true,  imageUrl: 'images/optimized/meeting-3.jpg' },
    { id: 'R_MULTI',  name: '多目的室',           capacity: 33,  note: '土足不可', periodBased: true,  imageUrl: 'images/optimized/multipurpose-room.jpg' },
    { id: 'R_STUDIO', name: '健康スタジオ',       capacity: 40,  note: '土足不可（専用シューズ）', periodBased: true,  imageUrl: 'images/optimized/health-studio.jpg' },
    { id: 'R_COOK',   name: 'クッキングスタジオ', capacity: 36,  note: '調理器具完備、土足不可', periodBased: true,  imageUrl: 'images/optimized/cooking-studio.jpg' }
  ];

  // ===== 料金表（Code.gs PRICING と同一・税込） =====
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
  };

  // ===== 附属設備（Code.gs EQUIPMENT と同一） =====
  // 列構成「分類 / 品名 / 数量 / 料金」。category/groups/items 構造で rowspan 結合を表現する。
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

  // ===== 時刻ユーティリティ（Code.gs と同等） =====
  function pad(n) { return ('0' + n).slice(-2); }

  function toMinutes_(hhmm) {
    if (typeof hhmm !== 'string') return null;
    var m = hhmm.match(/^([0-9]{1,2}):([0-9]{2})$/);
    if (!m) return null;
    var h = parseInt(m[1], 10), min = parseInt(m[2], 10);
    if (h < 0 || h > 23 || min < 0 || min > 59) return null;
    return h * 60 + min;
  }

  function isOverlapping_(aStart, aEnd, bStart, bEnd) {
    return aStart < bEnd && bStart < aEnd;
  }

  // 延長込み占有時間帯 [start,end]（経過分）。占有 = [区分開始 −前延長, 区分終了 +後延長]。
  // 延長は前後それぞれ最大1時間固定（Code.gs occupiedRange_ と同一）。
  function occupiedRange_(periodId, frontHours, backHours) {
    var period = getPeriod_(periodId);
    if (!period) return null;
    var s = toMinutes_(period.start), e = toMinutes_(period.end);
    if (s == null || e == null) return null;
    return { start: s - sanitizeHours_(frontHours) * 60, end: e + sanitizeHours_(backHours) * 60 };
  }

  function occupiedRangeFromTimes_(startMin, endMin, frontHours, backHours) {
    if (startMin == null || endMin == null) return null;
    return { start: startMin - sanitizeHours_(frontHours) * 60, end: endMin + sanitizeHours_(backHours) * 60 };
  }

  // 営業時間（開館/閉館）境界による延長可否（Code.gs businessHoursExtension_ と同一）。
  // 区分名のハードコードはせず、区分の開始/終了時刻と OPEN_TIME/CLOSE_TIME の比較で算出。
  //   - 前延長: 区分開始が開館時刻と同じなら不可（前に1時間延長すると開館前）。
  //   - 後延長: 区分終了が閉館時刻と同じなら不可（後に1時間延長すると閉館後）。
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
      front: (startMin != null) && (startMin > openMin),
      back: (endMin != null) && (endMin < closeMin)
    };
  }

  function getPeriod_(id) {
    for (var i = 0; i < PERIODS.length; i++) {
      if (PERIODS[i].id === id) return PERIODS[i];
    }
    return null;
  }

  function isValidDateStr_(dateStr) {
    if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(String(dateStr))) return false;
    var p = dateStr.split('-');
    var y = parseInt(p[0], 10), m = parseInt(p[1], 10), d = parseInt(p[2], 10);
    var dt = new Date(y, m - 1, d);
    return dt.getFullYear() === y && (dt.getMonth() + 1) === m && dt.getDate() === d;
  }

  function isClosedDay_(dateStr) {
    var p = dateStr.split('-');
    var m = parseInt(p[1], 10), d = parseInt(p[2], 10);
    if (m === YEAR_END_CLOSED.fromMonth && d >= YEAR_END_CLOSED.fromDay) return true;
    if (m === YEAR_END_CLOSED.toMonth && d <= YEAR_END_CLOSED.toDay) return true;
    return false;
  }

  // 土日のみで簡易判定（祝日カレンダーはプレビューでは参照しない）。
  function isHolidayOrWeekend_(dateStr) {
    var p = dateStr.split('-');
    var dt = new Date(parseInt(p[0], 10), parseInt(p[1], 10) - 1, parseInt(p[2], 10), 12, 0, 0);
    var dow = dt.getDay();
    return dow === 0 || dow === 6;
  }

  function computePrice_(roomId, periodId, dateStr) {
    var p = PRICING[roomId];
    if (!p) return null;
    var useHoliday = p.holiday && isHolidayOrWeekend_(dateStr);
    var table = useHoliday ? p.holiday : p.weekday;
    var price = table ? table[periodId] : null;
    return (typeof price === 'number') ? price : null;
  }

  // ===== 延長料金・冷暖房費の算定（Code.gs と同一ルール） =====
  var HVAC_MODE_LABELS = { use: '使用する', none: '使用しない', onsite: '当日決める' };
  // 延長は前/後それぞれ「1時間固定」（Code.gs と同一方針）。
  var MAX_EXTENSION_HOURS = 1;

  function computeExtensionUnit_(roomId, dateStr) {
    var p = PRICING[roomId];
    if (!p) return null;
    if (p.holiday) {
      return isHolidayOrWeekend_(dateStr) ? p.extensionHoliday : p.extensionWeekday;
    }
    return (typeof p.extension === 'number') ? p.extension : null;
  }

  function computeHvacUnit_(roomId) {
    var p = PRICING[roomId];
    if (!p) return null;
    return (typeof p.hvac === 'number') ? p.hvac : null;
  }

  function periodHoursCeil_(period) {
    if (!period) return 0;
    var mins = toMinutes_(period.end) - toMinutes_(period.start);
    if (!(mins > 0)) return 0;
    return Math.ceil(mins / 60);
  }

  function sanitizeHours_(v) {
    var n = parseInt(v, 10);
    if (isNaN(n) || n < 0) return 0;
    if (n > MAX_EXTENSION_HOURS) return MAX_EXTENSION_HOURS;
    return n;
  }

  function normalizeHvacMode_(v) {
    v = String(v || 'none');
    return (v === 'use' || v === 'none' || v === 'onsite') ? v : 'none';
  }

  // 入場料の徴収有無を真偽に正規化（Code.gs normalizeAdmissionCharged_ と同一）。
  function normalizeAdmissionCharged_(v) {
    return v === true || v === 1 || v === '1' || v === 'true' || v === 'yes' || v === 'charge';
  }

  // 入場料額を正の整数に正規化（Code.gs sanitizeAdmissionFee_ と同一）。正の整数でなければ null。
  function sanitizeAdmissionFee_(v) {
    var s = String(v == null ? '' : v).trim();
    if (!/^[0-9]+$/.test(s)) return null;
    var n = parseInt(s, 10);
    return (n >= 1) ? n : null;
  }

  // 入場料割増額を算定（Code.gs computeAdmissionSurcharge_ と同一）。
  // 当該料金＝基本区分料金のみが基準（延長・冷暖房・附属設備は対象外）。率は ≤3000→0.5／≥3001→1.0。
  function computeAdmissionSurcharge_(base, admissionCharged, admissionFee) {
    if (!admissionCharged) return 0;
    if (typeof base !== 'number') return 0;
    var fee = (typeof admissionFee === 'number') ? admissionFee : parseInt(admissionFee, 10);
    if (isNaN(fee) || fee <= 0) return 0;
    var rate = (fee <= 3000) ? 0.5 : 1.0;
    return Math.round(base * rate);
  }

  // ===== 申込者情報（確定フォーム7項目）のバリデーション（Code.gs と同一ルール） =====
  function isValidEmail_(s) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(s || '').trim());
  }

  // 数字・ハイフン・括弧・空白・先頭の + のみ許可し、数字が10〜11桁。
  function isValidPhone_(s) {
    var v = String(s || '').trim();
    if (!/^[0-9+\-() 　]+$/.test(v)) return false;
    var digits = v.replace(/[^0-9]/g, '');
    return digits.length >= 10 && digits.length <= 11;
  }

  // 予定参加人数を正の整数に正規化する。正の整数でなければ null。
  function sanitizeAttendees_(v) {
    var s = String(v == null ? '' : v).trim();
    if (!/^[0-9]+$/.test(s)) return null;
    var n = parseInt(s, 10);
    return (n >= 1) ? n : null;
  }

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
      base: base, extUnit: extUnit, hvacUnit: hvacUnit,
      frontHours: frontHours, backHours: backHours, extHours: extHours, extCost: extCost,
      periodH: periodH, hvacMode: hvacMode, hvacModeLabel: HVAC_MODE_LABELS[hvacMode],
      hvacHours: hvacHours, hvacCost: hvacCost,
      admissionCharged: admissionCharged, admissionFee: (admissionFee != null ? admissionFee : 0),
      admissionRate: admissionRate, admissionSurcharge: admissionSurcharge,
      total: total
    };
  }

  // ===== 施設一覧カタログ（Code.gs buildRoomCatalog_ と同等 / 料金は表示しない） =====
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

  // ===== 利用料金表（Code.gs buildFullPriceTable_ と同等） =====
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

  function todayStr_() {
    var t = new Date();
    return t.getFullYear() + '-' + pad(t.getMonth() + 1) + '-' + pad(t.getDate());
  }

  // ===== 簡易バリデーション =====
  // 本体は「過去の日時」を時刻単位で弾くが、プレビューでは当日も気軽に
  // 確認できるよう、過去“日付”のみ弾く（時刻チェックは緩和）。
  function validateBooking_(dateStr, periodId) {
    if (!isValidDateStr_(dateStr)) return '日付の形式が正しくありません。';
    if (!getPeriod_(periodId)) return '区分が正しくありません。';
    if (isClosedDay_(dateStr)) return '年末年始（12/29〜1/3）は休館日のため予約できません。';
    if (dateStr < todayStr_()) return '過去の日時は予約できません。';
    return null;
  }

  // ===== モック DB（localStorage） =====
  // v2: 予約レコードに前後延長(extFront/extBack)を保持し、延長込み占有で重なり判定する。
  // v3: 管理画面用に冷暖房区分ラベル(hvacLabel)・概算合計(total)も保持する。
  // v4: 申込者情報を7項目（name/address/phone/email/eventName/content/attendees）に刷新。
  // v5: 入場料徴収有無(admissionCharged)・入場料額(admissionFee)・入場料割増額(admissionSurcharge)を保持。
  var STORE_KEY = 'yoyaku_preview_reservations_v5';

  function loadStore_() {
    try {
      var raw = global.localStorage.getItem(STORE_KEY);
      if (raw) return JSON.parse(raw);
    } catch (e) { /* file:// で localStorage 不可の場合に備える */ }
    return null;
  }

  function saveStore_(list) {
    try {
      global.localStorage.setItem(STORE_KEY, JSON.stringify(list));
    } catch (e) { /* 失敗しても致命的ではない（メモリ上のみ） */ }
  }

  // localStorage が使えない環境向けのメモリフォールバック。
  var memoryStore = null;

  function getReservations_() {
    if (memoryStore) return memoryStore;
    var stored = loadStore_();
    memoryStore = stored || seedSampleReservations_();
    saveStore_(memoryStore);
    return memoryStore;
  }

  function persist_() { saveStore_(memoryStore); }

  /*
   * 当日を利用日とする現実的なサンプル予約を投入する。
   * 区分の重なり判定の結果、各区分で複数室が空き、
   * 「終日(ALLDAY)」は全室が埋まるため「空きなし」表示を確認できる。
   *
   * 延長込み重なり判定のデモ（front/back を含むサンプル）:
   *   - 会議室1（R_MTG1）: 「午前(9-12)＋後延長1時間」→ 占有 9:00-13:00。
   *       午前は素の区分が重なり空きなし。午後(13-17)は素の区分は空くが、
   *       「前延長(12-13)」を選ぶと占有 9-13 と重なるため確定不可（延長ステップで警告）。
   *   - 会議室2（R_MTG2）: 「午後(13-17)＋前延長1時間」→ 占有 12:00-17:00。
   *       午前(9-12)は素では空くが「後延長(12-13)」を選ぶと重なり確定不可。
   */
  function seedSampleReservations_() {
    var dateStr = todayStr_();
    var samples = [
      { roomId: 'R_HALL',   period: 'ALLDAY',   name: '美濃合唱団',     address: '岐阜県美濃市常盤町1-1', phone: '0575-00-0001', email: 'chorus@example.com',   eventName: '定期演奏会',     content: '定期演奏会のリハーサルと本番', attendees: 200, hvac: 'use', admissionCharged: true, admissionFee: 2000 },
      { roomId: 'R_MTGS1',  period: 'ALLDAY',   name: '美濃文化協会',   address: '岐阜県美濃市泉町6-6',   phone: '0575-00-0006', email: 'bunka@example.com',    eventName: '文化展示準備',   content: '終日の文化展示準備',           attendees: 10 },
      { roomId: 'R_MTGS2',  period: 'NIGHT',    name: '囲碁同好会',     address: '岐阜県美濃市相生町7-7', phone: '0575-00-0007', email: 'igo@example.com',      eventName: '夜間対局会',     content: '夜間の対局会',                 attendees: 12 },
      { roomId: 'R_MTG1',   period: 'AM',       name: '常盤町自治会',   address: '岐阜県美濃市常盤町2-2', phone: '0575-00-0002', email: 'jichikai@example.com', eventName: '役員会',         content: '役員会（後片付けのため後延長あり）', attendees: 15, extBack: 1 },
      { roomId: 'R_MTG2',   period: 'PM',       name: '美濃市商工会',   address: '岐阜県美濃市俵町5-5',   phone: '0575-00-0005', email: 'shokokai@example.com', eventName: '研修会',         content: '研修会（準備のため前延長あり）', attendees: 30, extFront: 1 },
      { roomId: 'R_MTG3',   period: 'PM_NIGHT', name: '美濃写真クラブ', address: '岐阜県美濃市広岡町8-8', phone: '0575-00-0008', email: 'photo@example.com',    eventName: '撮影会打合せ',   content: '撮影会の打合せと講評',         attendees: 18 },
      { roomId: 'R_MULTI',  period: 'AM',       name: '子育てサロン',   address: '岐阜県美濃市生櫛9-9',   phone: '0575-00-0009', email: 'kosodate@example.com', eventName: 'ふれあい活動',   content: '親子ふれあい活動',             attendees: 22 },
      { roomId: 'R_STUDIO', period: 'NIGHT',    name: 'ヨガサークル',   address: '岐阜県美濃市広岡町4-4', phone: '0575-00-0004', email: 'yoga@example.com',     eventName: '夜間ヨガ教室',   content: '夜間のヨガレッスン',           attendees: 25 },
      { roomId: 'R_COOK',   period: 'PM',       name: '親子料理クラブ', address: '岐阜県美濃市泉町3-3',   phone: '0575-00-0003', email: 'cooking@example.com',  eventName: '郷土料理教室',   content: '親子で郷土料理を作る教室',     attendees: 20 }
    ];

    var list = [];
    samples.forEach(function (s) {
      var period = getPeriod_(s.period);
      var room = roomById_(s.roomId);
      if (!period || !room) return;
      var extFront = sanitizeHours_(s.extFront);
      var extBack = sanitizeHours_(s.extBack);
      // 管理画面の概算合計・冷暖房区分ラベル・入場料割増は本体の保存列に合わせて算定して保持する。
      var extras = computeExtrasBreakdown_(s.roomId, s.period, dateStr,
        { frontHours: extFront, backHours: extBack, hvac: s.hvac,
          admissionCharged: s.admissionCharged, admissionFee: s.admissionFee });
      list.push({
        id: uuid_(),
        roomId: s.roomId,
        roomName: room.name,
        date: dateStr,
        period: s.period,
        periodLabel: period.label,
        start: period.start,
        end: period.end,
        name: s.name,
        address: s.address,
        phone: s.phone,
        email: s.email,
        eventName: s.eventName,
        content: s.content,
        attendees: s.attendees,
        price: computePrice_(s.roomId, s.period, dateStr),
        extFront: extFront,
        extBack: extBack,
        hvacLabel: extras.hvacModeLabel,
        admissionCharged: extras.admissionCharged,
        admissionFee: extras.admissionFee,
        admissionSurcharge: extras.admissionSurcharge,
        total: extras.total,
        status: 'confirmed',
        cancelToken: token_(),
        createdAt: new Date().toISOString(),
        cancelledAt: ''
      });
    });
    return list;
  }

  function roomById_(id) {
    for (var i = 0; i < ROOM_MASTER.length; i++) {
      if (ROOM_MASTER[i].id === id) return ROOM_MASTER[i];
    }
    return null;
  }

  function getActivePeriodRooms_() {
    return ROOM_MASTER.filter(function (r) { return r.periodBased; }).map(function (r) {
      return { id: r.id, name: r.name, capacity: r.capacity, note: r.note };
    });
  }

  function getConfirmedByDate_(dateStr) {
    return getReservations_().filter(function (r) {
      return r.status === 'confirmed' && r.date === dateStr;
    });
  }

  function uuid_() {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      var r = (Math.random() * 16) | 0;
      var v = c === 'x' ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }

  function token_() {
    return uuid_().replace(/-/g, '') + uuid_().replace(/-/g, '').slice(0, 16);
  }

  // ===== 管理画面の認証（デモ用・クライアント側照合）=====
  // ⚠ プレビューはサーバーが無いため、ID/パスワードをクライアント側で照合します。
  //    これはデモ目的でありセキュアではありません（本体は Script Properties に保持し
  //    サーバー側 verifyAdmin_ で照合）。ログイン→ダッシュボード→ログアウトの
  //    フロー・トークン受け渡しは本体と一致させています。
  var DEMO_ADMIN_ID = 'admin5010';
  var DEMO_ADMIN_PASS = 'user5010';
  var ADMIN_TOKEN_TTL_MS = 30 * 60 * 1000; // 30分（本体と同じ）
  var issuedAdminToken = null; // 直近に発行したトークン（{ value, exp }）

  function verifyAdmin_(id, pass) {
    return String(id) === DEMO_ADMIN_ID && String(pass) === DEMO_ADMIN_PASS;
  }

  function verifyAdminToken_(token) {
    if (!token || !issuedAdminToken) return false;
    if (String(token) !== issuedAdminToken.value) return false;
    return issuedAdminToken.exp > new Date().getTime();
  }

  // ===== サーバー関数のモック実装 =====
  var MockServer = {
    // 管理画面ログイン（本体 adminLogin と戻り値一致）。デモ照合。
    adminLogin: function (id, pass) {
      if (!verifyAdmin_(id, pass)) {
        return { ok: false, message: '管理者IDまたはパスワードが正しくありません。' };
      }
      var exp = new Date().getTime() + ADMIN_TOKEN_TTL_MS;
      issuedAdminToken = { value: 'demo-' + uuid_(), exp: exp };
      return { ok: true, token: issuedAdminToken.value, expiresAt: exp };
    },

    searchAvailableRooms: function (dateStr, periodId) {
      var err = validateBooking_(dateStr, periodId);
      if (err) return { ok: false, message: err };

      var period = getPeriod_(periodId);
      var reqStart = toMinutes_(period.start);
      var reqEnd = toMinutes_(period.end);

      var rooms = getActivePeriodRooms_();
      var dayReservations = getConfirmedByDate_(dateStr);

      // 既存予約の延長込み占有時間帯（経過分）を求めるヘルパ。
      function occOf(r) {
        return occupiedRangeFromTimes_(
          toMinutes_(r.start), toMinutes_(r.end), r.extFront, r.extBack);
      }

      // 延長は前/後それぞれ1時間固定。延長候補の時間帯（素の区分の前後1時間）。
      var EXT_MIN = MAX_EXTENSION_HOURS * 60;
      var frontExtStart = reqStart - EXT_MIN, frontExtEnd = reqStart;
      var backExtStart = reqEnd, backExtEnd = reqEnd + EXT_MIN;

      var available = rooms.filter(function (room) {
        for (var i = 0; i < dayReservations.length; i++) {
          var r = dayReservations[i];
          if (r.roomId !== room.id) continue;
          var occ = occOf(r);
          if (occ && isOverlapping_(reqStart, reqEnd, occ.start, occ.end)) return false;
        }
        return true;
      }).map(function (room) {
        var canExtendFront = true, canExtendBack = true;
        for (var k = 0; k < dayReservations.length; k++) {
          var rr = dayReservations[k];
          if (rr.roomId !== room.id) continue;
          var o = occOf(rr);
          if (!o) continue;
          if (isOverlapping_(frontExtStart, frontExtEnd, o.start, o.end)) canExtendFront = false;
          if (isOverlapping_(backExtStart, backExtEnd, o.start, o.end)) canExtendBack = false;
        }
        return {
          id: room.id,
          name: room.name,
          capacity: room.capacity,
          note: room.note,
          price: computePrice_(room.id, periodId, dateStr),
          extension: computeExtensionUnit_(room.id, dateStr),
          hvac: computeHvacUnit_(room.id),
          canExtendFront: canExtendFront,
          canExtendBack: canExtendBack
        };
      });

      return {
        ok: true,
        date: dateStr,
        period: periodId,
        periodLabel: period.label,
        time: period.start + '〜' + period.end,
        rooms: available
      };
    },

    createReservation: function (form) {
      form = form || {};
      var dateStr = String(form.date || '');
      var periodId = String(form.period || '');
      var roomId = String(form.roomId || '');
      var name = String(form.name || '').trim();
      var address = String(form.address || '').trim();
      var phone = String(form.phone || '').trim();
      var email = String(form.email || '').trim();
      var eventName = String(form.eventName || '').trim();
      var content = String(form.content || '').trim();
      var attendees = sanitizeAttendees_(form.attendees);
      var admissionCharged = normalizeAdmissionCharged_(form.admissionCharged);
      var admissionFee = sanitizeAdmissionFee_(form.admissionFee);
      var extrasInput = {
        frontHours: form.extFront,
        backHours: form.extBack,
        hvac: form.hvac,
        admissionCharged: admissionCharged,
        admissionFee: admissionFee
      };

      var err = validateBooking_(dateStr, periodId);
      if (err) return { ok: false, message: err };
      // 申込者情報の7項目はすべて必須（順番どおりに検証）。
      if (!name) return { ok: false, message: 'お名前（団体名）を入力してください。' };
      if (!address) return { ok: false, message: '住所を入力してください。' };
      if (!phone) return { ok: false, message: '連絡先電話番号を入力してください。' };
      if (!isValidPhone_(phone)) {
        return { ok: false, message: '連絡先電話番号を正しく入力してください（数字・ハイフンで10〜11桁）。' };
      }
      if (!email) return { ok: false, message: 'メールアドレスを入力してください。' };
      if (!isValidEmail_(email)) {
        return { ok: false, message: 'メールアドレスを正しく入力してください。' };
      }
      if (!eventName) return { ok: false, message: '行事名を入力してください。' };
      if (!content) return { ok: false, message: '内容を入力してください。' };
      if (attendees == null) {
        return { ok: false, message: '予定参加人数を正の整数で入力してください。' };
      }
      // 入場料を徴収する場合は金額（正の整数）が必須。徴収しない場合は金額不要。
      if (admissionCharged && admissionFee == null) {
        return { ok: false, message: '入場料を徴収する場合は、入場料の金額を正の整数で入力してください。' };
      }
      if (!roomId) return { ok: false, message: '部屋が選択されていません。' };

      var period = getPeriod_(periodId);
      var room = roomById_(roomId);
      if (!room || !room.periodBased) {
        return { ok: false, message: '指定された部屋が見つからないか、オンライン予約の対象外です。' };
      }

      // 確定直前の再チェック（延長込み占有時間帯で二重予約防止）。
      // 要求された前延長/後延長を含む占有が、既存予約（延長込み）と重ならないか検査。
      // 隣接区分の隙間（12-13/17-18）が延長で埋まるケースも弾く。境界時刻は重複扱いしない。
      var reqStart = toMinutes_(period.start);
      var reqEnd = toMinutes_(period.end);

      // 前延長・後延長の同時申込は不可（排他・UI を迂回した不正値を拒否）。
      if (sanitizeHours_(extrasInput.frontHours) > 0 && sanitizeHours_(extrasInput.backHours) > 0) {
        return { ok: false, message: '延長を申込される場合、前延長・後延長の同時の申込はできません。' };
      }

      // 営業時間境界による延長制限の再チェック（UI を迂回した不正値を拒否）。
      var bizExt = businessHoursExtension_(periodId);
      if (sanitizeHours_(extrasInput.frontHours) > 0 && !bizExt.front) {
        return { ok: false, message: '開館時刻（' + OPEN_TIME + '）に接する区分のため、前延長は選択できません。' };
      }
      if (sanitizeHours_(extrasInput.backHours) > 0 && !bizExt.back) {
        return { ok: false, message: '閉館時刻（' + CLOSE_TIME + '）に接する区分のため、後延長は選択できません。' };
      }

      var reqOcc = occupiedRange_(periodId, extrasInput.frontHours, extrasInput.backHours);
      var reqOccStart = reqOcc ? reqOcc.start : reqStart;
      var reqOccEnd = reqOcc ? reqOcc.end : reqEnd;
      var dayReservations = getConfirmedByDate_(dateStr);
      for (var j = 0; j < dayReservations.length; j++) {
        var r = dayReservations[j];
        if (r.roomId !== roomId) continue;
        var occ = occupiedRangeFromTimes_(toMinutes_(r.start), toMinutes_(r.end), r.extFront, r.extBack);
        if (occ && isOverlapping_(reqOccStart, reqOccEnd, occ.start, occ.end)) {
          var baseConflict = isOverlapping_(reqStart, reqEnd, occ.start, occ.end);
          return {
            ok: false,
            message: baseConflict
              ? '申し訳ありません。この区分には先に他の予約が入りました。別の部屋または区分をお選びください。'
              : '申し訳ありません。選択された延長を含む利用時間が、同じ部屋の他のご予約（延長を含む）と重なります。延長の有無を見直すか、別の部屋・区分をお選びください。'
          };
        }
      }

      var price = computePrice_(roomId, periodId, dateStr);
      var extras = computeExtrasBreakdown_(roomId, periodId, dateStr, extrasInput);
      var reservation = {
        id: uuid_(),
        roomId: roomId,
        roomName: room.name,
        date: dateStr,
        period: periodId,
        periodLabel: period.label,
        start: period.start,
        end: period.end,
        name: name,
        address: address,
        phone: phone,
        email: email,
        eventName: eventName,
        content: content,
        attendees: attendees,
        price: price,
        extras: extras,
        extFront: extras.frontHours,
        extBack: extras.backHours,
        hvacLabel: extras.hvacModeLabel,
        admissionCharged: extras.admissionCharged,
        admissionFee: extras.admissionFee,
        admissionSurcharge: extras.admissionSurcharge,
        total: extras.total,
        status: 'confirmed',
        cancelToken: token_(),
        createdAt: new Date().toISOString(),
        cancelledAt: ''
      };

      // 本体ではここで Google カレンダー登録・確認メール送信を行うが、
      // プレビューではスキップする（副作用なし）。
      getReservations_().push(reservation);
      persist_();

      return {
        ok: true,
        reservation: {
          id: reservation.id,
          roomName: reservation.roomName,
          date: reservation.date,
          periodLabel: reservation.periodLabel,
          start: reservation.start,
          end: reservation.end,
          name: reservation.name,
          address: reservation.address,
          phone: reservation.phone,
          email: reservation.email,
          eventName: reservation.eventName,
          content: reservation.content,
          attendees: reservation.attendees,
          price: reservation.price,
          extras: reservation.extras
        },
        cancelUrl: buildCancelUrl_(reservation.cancelToken)
      };
    },

    cancelReservationByToken: function (token) {
      var list = getReservations_();
      var found = null;
      for (var i = 0; i < list.length; i++) {
        if (String(list[i].cancelToken) === String(token)) { found = list[i]; break; }
      }
      if (!found) {
        return { ok: false, message: 'キャンセルリンクが無効です。トークンが見つかりませんでした。' };
      }
      var info = {
        roomName: found.roomName,
        date: found.date,
        periodLabel: found.periodLabel,
        start: found.start,
        end: found.end,
        name: found.name
      };
      if (found.status === 'cancelled') {
        return { ok: false, already: true, message: 'この予約はすでにキャンセル済みです。', reservation: info };
      }
      // 本体ではここで対応するカレンダー予定を削除するが、プレビューではスキップ。
      found.status = 'cancelled';
      found.cancelledAt = new Date().toISOString();
      persist_();
      return { ok: true, message: '予約をキャンセルしました。', reservation: info };
    },

    // 管理画面用に全予約レコードを取得する（本体 getReservationsForAdmin と戻り値一致）。
    getReservationsForAdmin: function (token) {
      if (!verifyAdminToken_(token)) {
        return { ok: false, authError: true, message: 'ログインが必要です（セッションの有効期限切れの可能性があります）。再度ログインしてください。' };
      }
      var list = getReservations_().map(toAdminItem_);
      list.sort(function (a, b) {
        if (a.date !== b.date) return a.date < b.date ? -1 : 1;
        var sa = toMinutes_(a.start), sb = toMinutes_(b.start);
        return (sa == null ? 0 : sa) - (sb == null ? 0 : sb);
      });
      return { ok: true, reservations: list };
    },

    // 予約 ID 指定でキャンセルする（本体 adminCancelReservation と戻り値一致）。
    adminCancelReservation: function (token, reservationId) {
      if (!verifyAdminToken_(token)) {
        return { ok: false, authError: true, message: 'ログインが必要です（セッションの有効期限切れの可能性があります）。再度ログインしてください。' };
      }
      var list = getReservations_();
      var found = null;
      for (var i = 0; i < list.length; i++) {
        if (String(list[i].id) === String(reservationId)) { found = list[i]; break; }
      }
      if (!found) {
        return { ok: false, message: '対象の予約が見つかりませんでした。' };
      }
      var info = {
        roomName: found.roomName,
        date: found.date,
        periodLabel: found.periodLabel,
        start: found.start,
        end: found.end,
        name: found.name
      };
      if (found.status === 'cancelled') {
        return { ok: false, already: true, message: 'この予約はすでにキャンセル済みです。', reservation: info };
      }
      // 本体ではここで対応するカレンダー予定を削除するが、プレビューではスキップ。
      found.status = 'cancelled';
      found.cancelledAt = new Date().toISOString();
      persist_();
      return { ok: true, message: '予約をキャンセルしました。', reservation: info };
    }
  };

  // 保存レコードを管理画面用アイテムへ正規化する（本体 getReservationsForAdmin の構造に一致）。
  function toAdminItem_(r) {
    return {
      id: r.id,
      roomId: r.roomId,
      roomName: r.roomName,
      date: r.date,
      period: r.period,
      periodLabel: r.periodLabel,
      start: r.start,
      end: r.end,
      name: r.name,
      address: r.address || '',
      phone: r.phone || '',
      email: r.email || '',
      eventName: r.eventName || '',
      content: r.content || '',
      attendees: (typeof r.attendees === 'number') ? r.attendees : sanitizeAttendees_(r.attendees),
      price: (typeof r.price === 'number') ? r.price : null,
      extFront: sanitizeHours_(r.extFront),
      extBack: sanitizeHours_(r.extBack),
      hvacLabel: r.hvacLabel || (r.extras && r.extras.hvacModeLabel) || HVAC_MODE_LABELS.none,
      admissionCharged: (typeof r.admissionCharged === 'boolean') ? r.admissionCharged
        : ((r.extras && typeof r.extras.admissionCharged === 'boolean') ? r.extras.admissionCharged : false),
      admissionFee: (typeof r.admissionFee === 'number') ? r.admissionFee
        : ((r.extras && typeof r.extras.admissionFee === 'number') ? r.extras.admissionFee : null),
      admissionSurcharge: (typeof r.admissionSurcharge === 'number') ? r.admissionSurcharge
        : ((r.extras && typeof r.extras.admissionSurcharge === 'number') ? r.extras.admissionSurcharge : null),
      total: (typeof r.total === 'number') ? r.total
        : ((r.extras && typeof r.extras.total === 'number') ? r.extras.total : null),
      status: r.status,
      createdAt: r.createdAt || '',
      cancelledAt: r.cancelledAt || ''
    };
  }

  // キャンセル URL（本体: Web アプリ URL?action=cancel&token=...）。
  // プレビューでは同フォルダの cancel.html を指す。
  function buildCancelUrl_(token) {
    return 'cancel.html?action=cancel&token=' + encodeURIComponent(token);
  }

  // ===== google.script.run のモック =====
  // 本体同様、各 google.script.run アクセスで新しいランナーを返し、
  // withSuccessHandler / withFailureHandler チェーンに対応する。
  function makeRunner() {
    var successCb = null;
    var failureCb = null;

    function invoke(fn) {
      // サーバー往復・スピナー表示を体感できるよう少し遅延させる。
      global.setTimeout(function () {
        try {
          var res = fn();
          if (successCb) successCb(res);
        } catch (e) {
          if (failureCb) failureCb(e);
        }
      }, 350);
    }

    var api = {
      withSuccessHandler: function (cb) { successCb = cb; return api; },
      withFailureHandler: function (cb) { failureCb = cb; return api; },
      searchAvailableRooms: function (d, p) { invoke(function () { return MockServer.searchAvailableRooms(d, p); }); return api; },
      createReservation: function (form) { invoke(function () { return MockServer.createReservation(form); }); return api; },
      cancelReservationByToken: function (t) { invoke(function () { return MockServer.cancelReservationByToken(t); }); return api; },
      adminLogin: function (id, pass) { invoke(function () { return MockServer.adminLogin(id, pass); }); return api; },
      getReservationsForAdmin: function (token) { invoke(function () { return MockServer.getReservationsForAdmin(token); }); return api; },
      adminCancelReservation: function (token, id) { invoke(function () { return MockServer.adminCancelReservation(token, id); }); return api; }
    };
    return api;
  }

  var googleMock = { script: {} };
  Object.defineProperty(googleMock.script, 'run', { get: function () { return makeRunner(); } });

  // 既存の google があっても上書きしない範囲でマージ。
  if (!global.google) global.google = googleMock;
  else if (!global.google.script) global.google.script = googleMock.script;

  // ページ側（テンプレート展開・キャンセル画面）から参照する公開オブジェクト。
  global.PREVIEW = {
    FACILITY: FACILITY,
    OPEN_TIME: OPEN_TIME,
    CLOSE_TIME: CLOSE_TIME,
    PERIODS: PERIODS,
    ROOMS: buildRoomCatalog_(),
    PRICE_TABLE: buildFullPriceTable_(),
    EQUIPMENT: EQUIPMENT,
    MockServer: MockServer,
    resetStore: function () {
      try { global.localStorage.removeItem(STORE_KEY); } catch (e) {}
      memoryStore = null;
    }
  };
})(window);
