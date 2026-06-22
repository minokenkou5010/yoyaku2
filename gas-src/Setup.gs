/**
 * 初期セットアップ / サンプルデータ投入
 * ====================================
 * GAS エディタで setup() を一度だけ実行すると、
 *   1) DB スプレッドシート（部屋マスタ・予約レコード）を作成
 *   2) 会議室共通カレンダーを作成
 *   3) それぞれの ID を Script Properties に保存
 *   4) 部屋マスタ（実データ）とサンプル予約を投入
 * を行う。手順の詳細は README.md を参照。
 */

/**
 * 初期セットアップのエントリポイント。
 * 既にセットアップ済みの場合は再作成せず、不足分のみ補う（再実行安全）。
 */
function setup() {
  var props = PropertiesService.getScriptProperties();

  // ---- 1. スプレッドシート（DB）----
  var ssId = props.getProperty(PROP.SPREADSHEET_ID);
  var ss;
  if (ssId) {
    ss = SpreadsheetApp.openById(ssId);
  } else {
    ss = SpreadsheetApp.create(FACILITY.name + ' 予約DB');
    props.setProperty(PROP.SPREADSHEET_ID, ss.getId());
  }
  initRoomsSheet_(ss);
  initReservationsSheet_(ss);

  // ---- 2. カレンダー ----
  var calId = props.getProperty(PROP.CALENDAR_ID);
  if (!calId) {
    var cal = CalendarApp.createCalendar(FACILITY.name + ' 予約', {
      summary: FACILITY.name + ' の部屋予約を集約するカレンダー',
      timeZone: TIMEZONE
    });
    props.setProperty(PROP.CALENDAR_ID, cal.getId());
  }

  // ---- 3. 管理画面の資格情報（未設定時のみ既定値を投入）----
  // 本番では必ず Script Properties の ADMIN_ID / ADMIN_PASS を変更すること（README 参照）。
  if (!props.getProperty(PROP.ADMIN_ID)) {
    props.setProperty(PROP.ADMIN_ID, DEFAULT_ADMIN_ID);
  }
  if (!props.getProperty(PROP.ADMIN_PASS)) {
    props.setProperty(PROP.ADMIN_PASS, DEFAULT_ADMIN_PASS);
  }

  // ---- 4. データ投入 ----
  seedRooms_();
  seedSampleReservations_();

  var url = '';
  try { url = ScriptApp.getService().getUrl() || '(まだ未デプロイ)'; } catch (e) { url = '(まだ未デプロイ)'; }

  Logger.log('セットアップ完了');
  Logger.log('DB スプレッドシート: ' + ss.getUrl());
  Logger.log('カレンダーID: ' + props.getProperty(PROP.CALENDAR_ID));
  Logger.log('Web アプリ URL: ' + url);
}

/** 部屋マスタのシートとヘッダを用意する。 */
function initRoomsSheet_(ss) {
  var sheet = ss.getSheetByName(SHEET_ROOMS);
  if (!sheet) sheet = ss.insertSheet(SHEET_ROOMS);
  if (sheet.getLastRow() === 0) {
    var header = [];
    header[ROOM_COL.ID - 1] = '部屋ID';
    header[ROOM_COL.NAME - 1] = '部屋名';
    header[ROOM_COL.CAPACITY - 1] = '定員';
    header[ROOM_COL.NOTE - 1] = '備考';
    header[ROOM_COL.PERIOD_BASED - 1] = '区分予約対象';
    header[ROOM_COL.ACTIVE - 1] = '有効';
    sheet.appendRow(header);
    sheet.setFrozenRows(1);
  }
  removeDefaultSheet_(ss);
}

/** 予約レコードのシートとヘッダを用意する。 */
function initReservationsSheet_(ss) {
  var sheet = ss.getSheetByName(SHEET_RESERVATIONS);
  if (!sheet) sheet = ss.insertSheet(SHEET_RESERVATIONS);
  if (sheet.getLastRow() === 0) {
    var header = [];
    header[RES_COL.ID - 1] = '予約ID';
    header[RES_COL.ROOM_ID - 1] = '部屋ID';
    header[RES_COL.ROOM_NAME - 1] = '部屋名';
    header[RES_COL.DATE - 1] = '利用日';
    header[RES_COL.PERIOD - 1] = '区分ID';
    header[RES_COL.PERIOD_LABEL - 1] = '区分';
    header[RES_COL.START - 1] = '開始';
    header[RES_COL.END - 1] = '終了';
    header[RES_COL.NAME - 1] = 'お名前（団体名）';
    header[RES_COL.ADDRESS - 1] = '住所';
    header[RES_COL.PHONE - 1] = '連絡先電話番号';
    header[RES_COL.EMAIL - 1] = 'メールアドレス';
    header[RES_COL.EVENT_NAME - 1] = '行事名';
    header[RES_COL.CONTENT - 1] = '内容';
    header[RES_COL.ATTENDEES - 1] = '予定参加人数';
    header[RES_COL.PRICE - 1] = '概算料金';
    header[RES_COL.STATUS - 1] = '状態';
    header[RES_COL.CANCEL_TOKEN - 1] = 'キャンセルトークン';
    header[RES_COL.EVENT_ID - 1] = 'カレンダーイベントID';
    header[RES_COL.CREATED_AT - 1] = '作成日時';
    header[RES_COL.CANCELLED_AT - 1] = 'キャンセル日時';
    header[RES_COL.EXT_FRONT - 1] = '前延長(時間)';
    header[RES_COL.EXT_BACK - 1] = '後延長(時間)';
    header[RES_COL.HVAC - 1] = '冷暖房費区分';
    header[RES_COL.ADMISSION_CHARGED - 1] = '入場料徴収有無';
    header[RES_COL.ADMISSION_FEE - 1] = '入場料額';
    header[RES_COL.ADMISSION_SURCHARGE - 1] = '入場料割増額';
    header[RES_COL.TOTAL - 1] = '概算合計';
    sheet.appendRow(header);
    sheet.setFrozenRows(1);
    // 日付・時刻列を文字列として扱うため書式を「書式なしテキスト」にする。
    var maxRows = sheet.getMaxRows() - 1;
    sheet.getRange(2, RES_COL.DATE, maxRows, 1).setNumberFormat('@');
    sheet.getRange(2, RES_COL.START, maxRows, 2).setNumberFormat('@');
  }
  removeDefaultSheet_(ss);
}

/** create() 直後に残る既定の "シート1"/"Sheet1" を削除する。 */
function removeDefaultSheet_(ss) {
  ['シート1', 'Sheet1'].forEach(function (n) {
    var s = ss.getSheetByName(n);
    if (s && ss.getSheets().length > 2) ss.deleteSheet(s);
  });
}

/**
 * 部屋マスタ（実データ）を投入する。既に同 ID があればスキップ（再実行安全）。
 */
function seedRooms_() {
  var sheet = getRoomsSheet_();
  var existing = {};
  var values = sheet.getDataRange().getValues();
  for (var i = 1; i < values.length; i++) {
    if (values[i][ROOM_COL.ID - 1]) existing[String(values[i][ROOM_COL.ID - 1])] = true;
  }

  ROOM_MASTER.forEach(function (r) {
    if (existing[r.id]) return;
    var row = [];
    row[ROOM_COL.ID - 1] = r.id;
    row[ROOM_COL.NAME - 1] = r.name;
    row[ROOM_COL.CAPACITY - 1] = r.capacity;
    row[ROOM_COL.NOTE - 1] = r.note;
    row[ROOM_COL.PERIOD_BASED - 1] = r.periodBased;
    row[ROOM_COL.ACTIVE - 1] = true;
    sheet.appendRow(row);
  });
}

/**
 * 実部屋・実区分を使った現実的なサンプル予約を投入する。
 * 実行日の翌日を利用日とし、カレンダー予定も作成して DB とカレンダーの対応を保つ。
 * 既にサンプルが入っていれば重複投入しない。
 */
function seedSampleReservations_() {
  var sheet = getReservationsSheet_();
  var values = sheet.getDataRange().getValues();
  for (var i = 1; i < values.length; i++) {
    if (values[i][RES_COL.ID - 1]) return; // 既存ありなら投入しない
  }

  var tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  // 翌日が休館日なら投入をスキップ（不整合防止）。
  var dateStr = Utilities.formatDate(tomorrow, TIMEZONE, 'yyyy-MM-dd');

  var samples = [
    { roomId: 'R_HALL',   period: 'ALLDAY',   name: '美濃合唱団',     address: '岐阜県美濃市常盤町1-1',   phone: '0575-00-0001', email: 'chorus@example.com',   eventName: '定期演奏会',     content: '定期演奏会のリハーサルと本番', attendees: 200, hvac: 'use', admissionCharged: true, admissionFee: 2000 },
    { roomId: 'R_MTG1',   period: 'AM',       name: '常盤町自治会',   address: '岐阜県美濃市常盤町2-2',   phone: '0575-00-0002', email: 'jichikai@example.com', eventName: '役員会',         content: '月例の役員会',                 attendees: 15 },
    { roomId: 'R_COOK',   period: 'PM',       name: '親子料理クラブ', address: '岐阜県美濃市泉町3-3',     phone: '0575-00-0003', email: 'cooking@example.com',  eventName: '郷土料理教室',   content: '親子で郷土料理を作る教室',     attendees: 20 },
    { roomId: 'R_STUDIO', period: 'NIGHT',    name: 'ヨガサークル',   address: '岐阜県美濃市広岡町4-4',   phone: '0575-00-0004', email: 'yoga@example.com',     eventName: '夜間ヨガ教室',   content: '夜間のヨガレッスン',           attendees: 25 },
    { roomId: 'R_MTG2',   period: 'AM_PM',    name: '美濃市商工会',   address: '岐阜県美濃市俵町5-5',     phone: '0575-00-0005', email: 'shokokai@example.com', eventName: '研修会',         content: '会員向けの研修会',             attendees: 30 }
  ];

  samples.forEach(function (s) {
    var period = getPeriod_(s.period);
    var room = null;
    for (var k = 0; k < ROOM_MASTER.length; k++) {
      if (ROOM_MASTER[k].id === s.roomId) { room = ROOM_MASTER[k]; break; }
    }
    if (!room || !period) return;

    // 概算合計・冷暖房区分・入場料割増などの保存列を満たすため料金内訳を算定する。
    var extras = computeExtrasBreakdown_(s.roomId, s.period, dateStr, {
      frontHours: s.extFront,
      backHours: s.extBack,
      hvac: s.hvac,
      admissionCharged: s.admissionCharged,
      admissionFee: s.admissionFee
    });

    var reservation = {
      id: Utilities.getUuid(),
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
      extras: extras,
      status: STATUS.CONFIRMED,
      cancelToken: generateToken_(),
      createdAt: new Date().toISOString()
    };

    try {
      reservation.eventId = createCalendarEvent_(reservation);
    } catch (e) {
      reservation.eventId = '';
      Logger.log('サンプル予約のカレンダー作成に失敗（処理は継続）: ' + e);
    }

    sheet.appendRow(reservationToRow_(reservation));
  });

  Logger.log('サンプル予約を投入しました（利用日: ' + dateStr + '）');
}

/**
 * 開発用: スプレッドシートとカレンダーの ID 設定を解除する（データ自体は消さない）。
 */
function resetProperties() {
  PropertiesService.getScriptProperties().deleteProperty(PROP.SPREADSHEET_ID);
  PropertiesService.getScriptProperties().deleteProperty(PROP.CALENDAR_ID);
  Logger.log('Script Properties をリセットしました。');
}
