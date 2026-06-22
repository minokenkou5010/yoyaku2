/**
 * 予約ロジック（DB アクセス・空き検索・予約確定・キャンセル）
 * ==========================================================
 * DB は Google スプレッドシート。正本（source of truth）はこのスプレッドシートであり、
 * 空き判定もここで行う。Google カレンダーは「自動連携先」であって判定には使わない。
 *
 * 予約単位は「区分」。重なり判定は区分が表す時間帯（時刻）ベースで行うため、
 * 終日／午前・午後 などの連続区分も既存予約と正しく衝突判定される。
 */

// ===== スプレッドシート（DB）アクセス =====

function getDb_() {
  var id = PropertiesService.getScriptProperties().getProperty(PROP.SPREADSHEET_ID);
  if (!id) {
    throw new Error('スプレッドシートが未設定です。先に setup() を実行してください。');
  }
  return SpreadsheetApp.openById(id);
}

function getRoomsSheet_() {
  return getDb_().getSheetByName(SHEET_ROOMS);
}

function getReservationsSheet_() {
  return getDb_().getSheetByName(SHEET_RESERVATIONS);
}

/**
 * 区分予約の対象となる有効な部屋を配列で返す（periodBased=true のみ）。
 * @return {Array<{id,name,capacity,note}>}
 */
function getRooms_() {
  var sheet = getRoomsSheet_();
  var values = sheet.getDataRange().getValues();
  var rooms = [];
  for (var i = 1; i < values.length; i++) {
    var row = values[i];
    var id = row[ROOM_COL.ID - 1];
    if (!id) continue;
    if (!isTrue_(row[ROOM_COL.ACTIVE - 1])) continue;
    if (!isTrue_(row[ROOM_COL.PERIOD_BASED - 1])) continue; // 区分予約対象外の部屋は除外
    rooms.push({
      id: String(id),
      name: String(row[ROOM_COL.NAME - 1]),
      capacity: row[ROOM_COL.CAPACITY - 1],
      note: String(row[ROOM_COL.NOTE - 1] || '')
    });
  }
  return rooms;
}

/** TRUE/true/"TRUE" を真と見なす。 */
function isTrue_(v) {
  return v === true || String(v).toUpperCase() === 'TRUE';
}

/**
 * 指定日の confirmed な予約をすべて返す（部屋横断）。
 * start/end は区分の素の時刻帯、occStart/occEnd は保存済みの前後延長を加えた
 * 「延長込み占有時間帯」（いずれも経過分）。重なり判定はこの占有時間帯で行う。
 * @return {Array<{rowIndex,roomId,start,end,extFront,extBack,occStart,occEnd}>}
 */
function getConfirmedReservationsByDate_(dateStr) {
  var sheet = getReservationsSheet_();
  var values = sheet.getDataRange().getValues();
  var list = [];
  for (var i = 1; i < values.length; i++) {
    var row = values[i];
    if (String(row[RES_COL.STATUS - 1]) !== STATUS.CONFIRMED) continue;
    if (formatDateCell_(row[RES_COL.DATE - 1]) !== dateStr) continue;
    var start = toMinutes_(formatTimeCell_(row[RES_COL.START - 1]));
    var end = toMinutes_(formatTimeCell_(row[RES_COL.END - 1]));
    var extFront = sanitizeHours_(row[RES_COL.EXT_FRONT - 1]);
    var extBack = sanitizeHours_(row[RES_COL.EXT_BACK - 1]);
    var occ = occupiedRangeFromTimes_(start, end, extFront, extBack);
    list.push({
      rowIndex: i + 1,
      roomId: String(row[RES_COL.ROOM_ID - 1]),
      start: start,
      end: end,
      extFront: extFront,
      extBack: extBack,
      occStart: occ ? occ.start : start,
      occEnd: occ ? occ.end : end
    });
  }
  return list;
}

/** 日付セルが Date でも文字列でも "yyyy-MM-dd" に正規化する。 */
function formatDateCell_(value) {
  if (value instanceof Date) {
    return Utilities.formatDate(value, TIMEZONE, 'yyyy-MM-dd');
  }
  return String(value).trim();
}

/** 時刻セルが Date でも文字列でも "HH:mm" に正規化する。 */
function formatTimeCell_(value) {
  if (value instanceof Date) {
    return Utilities.formatDate(value, TIMEZONE, 'HH:mm');
  }
  return String(value).trim();
}

// ===== 入力バリデーション =====

/**
 * 日付・区分の共通バリデーション。問題があればメッセージ文字列、無ければ null。
 * @param {string} dateStr
 * @param {string} periodId
 * @param {string} [roomId] - 予約可能期間（部屋種別）チェック用。省略時は default を使用。
 */
function validateBooking_(dateStr, periodId, roomId) {
  if (!isValidDateStr_(dateStr)) {
    return '日付の形式が正しくありません。';
  }
  var period = getPeriod_(periodId);
  if (!period) {
    return '区分が正しくありません。';
  }
  if (isClosedDay_(dateStr)) {
    return '年末年始（12/29〜1/3）は休館日のため予約できません。';
  }

  // 過去日時の禁止（区分の開始時刻が現在より前なら不可）。
  var startDate = toDate_(dateStr, period.start);
  if (startDate.getTime() < new Date().getTime()) {
    return '過去の日時は予約できません。';
  }

  // 予約可能期間（先すぎる予約の抑止）。
  // roomId 未指定（＝空き検索）の場合は最も緩い上限で判定し、確定時に部屋種別で厳密判定する。
  var maxAhead;
  if (!roomId) {
    maxAhead = Math.max(RESERVABLE_DAYS_AHEAD.hall, RESERVABLE_DAYS_AHEAD.default);
  } else {
    maxAhead = (roomId === 'R_HALL') ? RESERVABLE_DAYS_AHEAD.hall : RESERVABLE_DAYS_AHEAD.default;
  }
  if (maxAhead && maxAhead > 0) {
    var limit = new Date();
    limit.setHours(0, 0, 0, 0);
    limit.setDate(limit.getDate() + maxAhead);
    if (toDate_(dateStr, '00:00').getTime() > limit.getTime()) {
      return '予約できるのは約 ' + maxAhead + ' 日先までです。窓口（' + FACILITY.tel + '）にお問い合わせください。';
    }
  }

  return null;
}

// ===== 空き部屋検索（時間枠ファースト・区分制） =====

/**
 * 指定の日付・区分で空いている部屋の一覧を返す。料金概算も付与する。
 * UI（クライアント）から google.script.run で呼ばれる。
 * @return {Object} { ok:true, rooms:[...] } または { ok:false, message }
 */
function searchAvailableRooms(dateStr, periodId) {
  try {
    var err = validateBooking_(dateStr, periodId);
    if (err) return { ok: false, message: err };

    var period = getPeriod_(periodId);
    var reqStart = toMinutes_(period.start);
    var reqEnd = toMinutes_(period.end);

    var rooms = getRooms_();
    var dayReservations = getConfirmedReservationsByDate_(dateStr);

    // 延長は前/後それぞれ1時間固定。延長候補の時間帯（素の区分の前後1時間）。
    var EXT_MIN = MAX_EXTENSION_HOURS * 60;
    var frontExtStart = reqStart - EXT_MIN, frontExtEnd = reqStart;
    var backExtStart = reqEnd, backExtEnd = reqEnd + EXT_MIN;

    var available = rooms.filter(function (room) {
      // 既存予約は「延長込み占有時間帯」で判定（隣接区分の延長で埋まる隙間も考慮）。
      // 要求側は延長選択前のため、素の区分時間帯で重なりを見る。
      for (var i = 0; i < dayReservations.length; i++) {
        var r = dayReservations[i];
        if (r.roomId !== room.id) continue;
        if (isOverlapping_(reqStart, reqEnd, r.occStart, r.occEnd)) {
          return false;
        }
      }
      return true;
    }).map(function (room) {
      // この区分で前/後の1時間延長が（既存予約の占有と重ならず）可能かを返す。
      // 延長ステップで「延長を含めると空かない」候補を事前に知らせるために使う。
      var canExtendFront = true, canExtendBack = true;
      for (var k = 0; k < dayReservations.length; k++) {
        var rr = dayReservations[k];
        if (rr.roomId !== room.id) continue;
        if (isOverlapping_(frontExtStart, frontExtEnd, rr.occStart, rr.occEnd)) canExtendFront = false;
        if (isOverlapping_(backExtStart, backExtEnd, rr.occStart, rr.occEnd)) canExtendBack = false;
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
  } catch (e) {
    return { ok: false, message: '空き検索でエラーが発生しました: ' + e.message };
  }
}

// ===== 予約確定 =====

/**
 * 予約を確定する。
 * 二重予約防止:
 *   1) LockService によるスクリプトロックで同時実行を直列化。
 *   2) ロック取得後に最新の予約状況を読み直す「確定直前の再チェック」。
 *   3) 区分の時刻帯で重なりが無ければ書き込み → カレンダー予定作成。
 * @return {Object} 成功時 { ok:true, reservation, cancelUrl }、失敗時 { ok:false, message }
 */
function createReservation(form) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
  } catch (e) {
    return { ok: false, message: 'ただいま混み合っています。少し時間をおいて再度お試しください。' };
  }

  try {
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

    var err = validateBooking_(dateStr, periodId, roomId);
    if (err) return { ok: false, message: err };

    // 申込者情報の7項目はすべて必須（順番どおりに検証して分かりやすく案内）。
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

    // 部屋の存在確認（区分予約対象のみ）。
    var rooms = getRooms_();
    var room = null;
    for (var i = 0; i < rooms.length; i++) {
      if (rooms[i].id === roomId) { room = rooms[i]; break; }
    }
    if (!room) return { ok: false, message: '指定された部屋が見つからないか、オンライン予約の対象外です。' };

    // ---- 確定直前の再チェック（ロック保持中に最新状態を読み直す） ----
    // 要求された前延長/後延長を含む占有時間帯が、既存予約（延長込み）と
    // 重ならないか検査する。隣接区分どうしの隙間（12-13/17-18）が延長で
    // 埋まるケースも正しく弾く。端が接するだけ（境界時刻）は重複扱いしない。
    var reqStart = toMinutes_(period.start);
    var reqEnd = toMinutes_(period.end);

    // ---- 前延長・後延長の同時申込は不可（排他・UI を迂回した不正値を拒否） ----
    if (sanitizeHours_(extrasInput.frontHours) > 0 && sanitizeHours_(extrasInput.backHours) > 0) {
      return {
        ok: false,
        message: '延長を申込される場合、前延長・後延長の同時の申込はできません。'
      };
    }

    // ---- 営業時間境界による延長制限の再チェック（UI を迂回した不正値を拒否） ----
    // 開館/閉館に接する区分では、その方向の延長は時刻的に成立しないため弾く。
    var bizExt = businessHoursExtension_(periodId);
    if (sanitizeHours_(extrasInput.frontHours) > 0 && !bizExt.front) {
      return {
        ok: false,
        message: '開館時刻（' + OPEN_TIME + '）に接する区分のため、前延長は選択できません。'
      };
    }
    if (sanitizeHours_(extrasInput.backHours) > 0 && !bizExt.back) {
      return {
        ok: false,
        message: '閉館時刻（' + CLOSE_TIME + '）に接する区分のため、後延長は選択できません。'
      };
    }

    var reqOcc = occupiedRange_(periodId, extrasInput.frontHours, extrasInput.backHours);
    var reqOccStart = reqOcc ? reqOcc.start : reqStart;
    var reqOccEnd = reqOcc ? reqOcc.end : reqEnd;
    var dayReservations = getConfirmedReservationsByDate_(dateStr);
    for (var j = 0; j < dayReservations.length; j++) {
      var r = dayReservations[j];
      if (r.roomId !== roomId) continue;
      if (isOverlapping_(reqOccStart, reqOccEnd, r.occStart, r.occEnd)) {
        // 素の区分自体が埋まったのか、延長分が原因かでメッセージを出し分ける。
        var baseConflict = isOverlapping_(reqStart, reqEnd, r.occStart, r.occEnd);
        return {
          ok: false,
          message: baseConflict
            ? '申し訳ありません。この区分には先に他の予約が入りました。別の部屋または区分をお選びください。'
            : '申し訳ありません。選択された延長を含む利用時間が、同じ部屋の他のご予約（延長を含む）と重なります。延長の有無を見直すか、別の部屋・区分をお選びください。'
        };
      }
    }

    // ---- 予約オブジェクト ----
    var price = computePrice_(roomId, periodId, dateStr);
    var extras = computeExtrasBreakdown_(roomId, periodId, dateStr, extrasInput);
    var reservation = {
      id: Utilities.getUuid(),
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
      status: STATUS.CONFIRMED,
      cancelToken: generateToken_(),
      createdAt: new Date().toISOString()
    };

    // カレンダー予定を先に作成し、ID を取得してから 1 行で書き込む。
    var eventId;
    try {
      eventId = createCalendarEvent_(reservation);
    } catch (calErr) {
      return { ok: false, message: 'カレンダー登録に失敗しました: ' + calErr.message };
    }
    reservation.eventId = eventId;

    var sheet = getReservationsSheet_();
    sheet.appendRow(reservationToRow_(reservation));

    var cancelUrl = buildCancelUrl_(reservation.cancelToken);

    try {
      sendConfirmationMail_(reservation, cancelUrl);
    } catch (mailErr) {
      console.warn('確認メール送信に失敗: ' + mailErr);
    }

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
      cancelUrl: cancelUrl
    };
  } catch (e) {
    return { ok: false, message: '予約処理でエラーが発生しました: ' + e.message };
  } finally {
    lock.releaseLock();
  }
}

/** 予約オブジェクトをシート 1 行の配列に変換する。 */
function reservationToRow_(r) {
  var row = [];
  row[RES_COL.ID - 1] = r.id;
  row[RES_COL.ROOM_ID - 1] = r.roomId;
  row[RES_COL.ROOM_NAME - 1] = r.roomName;
  row[RES_COL.DATE - 1] = r.date;
  row[RES_COL.PERIOD - 1] = r.period;
  row[RES_COL.PERIOD_LABEL - 1] = r.periodLabel;
  row[RES_COL.START - 1] = r.start;
  row[RES_COL.END - 1] = r.end;
  row[RES_COL.NAME - 1] = r.name;
  row[RES_COL.ADDRESS - 1] = r.address;
  row[RES_COL.PHONE - 1] = r.phone;
  row[RES_COL.EMAIL - 1] = r.email;
  row[RES_COL.EVENT_NAME - 1] = r.eventName;
  row[RES_COL.CONTENT - 1] = r.content;
  row[RES_COL.ATTENDEES - 1] = (typeof r.attendees === 'number') ? r.attendees : '';
  row[RES_COL.PRICE - 1] = (typeof r.price === 'number') ? r.price : '';
  row[RES_COL.STATUS - 1] = r.status;
  row[RES_COL.CANCEL_TOKEN - 1] = r.cancelToken;
  row[RES_COL.EVENT_ID - 1] = r.eventId || '';
  row[RES_COL.CREATED_AT - 1] = r.createdAt;
  row[RES_COL.CANCELLED_AT - 1] = '';
  var ex = r.extras || {};
  row[RES_COL.EXT_FRONT - 1] = (typeof ex.frontHours === 'number') ? ex.frontHours : 0;
  row[RES_COL.EXT_BACK - 1] = (typeof ex.backHours === 'number') ? ex.backHours : 0;
  row[RES_COL.HVAC - 1] = ex.hvacModeLabel || HVAC_MODE_LABELS.none;
  row[RES_COL.ADMISSION_CHARGED - 1] = ex.admissionCharged ? '徴収する' : '徴収しない';
  row[RES_COL.ADMISSION_FEE - 1] = (typeof ex.admissionFee === 'number') ? ex.admissionFee : 0;
  row[RES_COL.ADMISSION_SURCHARGE - 1] = (typeof ex.admissionSurcharge === 'number') ? ex.admissionSurcharge : 0;
  row[RES_COL.TOTAL - 1] = (typeof ex.total === 'number') ? ex.total : '';
  return row;
}

// ===== キャンセル =====

/** トークンから予約行を探す。@return {Object|null} { rowIndex, data, sheet } */
function findReservationByToken_(token) {
  if (!token) return null;
  var sheet = getReservationsSheet_();
  var values = sheet.getDataRange().getValues();
  for (var i = 1; i < values.length; i++) {
    if (String(values[i][RES_COL.CANCEL_TOKEN - 1]) === String(token)) {
      return { rowIndex: i + 1, data: values[i], sheet: sheet };
    }
  }
  return null;
}

/**
 * トークンを使って予約をキャンセルする。
 * スプレッドシートを cancelled にし、対応するカレンダー予定を削除する。
 * ロックで同時実行を防ぎ、二重キャンセルも検出する。
 */
function cancelReservationByToken(token) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
  } catch (e) {
    return { ok: false, message: 'ただいま混み合っています。少し時間をおいて再度お試しください。' };
  }

  try {
    var found = findReservationByToken_(token);
    if (!found) {
      return { ok: false, message: 'キャンセルリンクが無効です。トークンが見つかりませんでした。' };
    }

    var data = found.data;
    if (String(data[RES_COL.STATUS - 1]) === STATUS.CANCELLED) {
      return {
        ok: false,
        already: true,
        message: 'この予約はすでにキャンセル済みです。',
        reservation: cancelInfo_(data)
      };
    }

    deleteCalendarEvent_(String(data[RES_COL.EVENT_ID - 1]));

    var sheet = found.sheet;
    sheet.getRange(found.rowIndex, RES_COL.STATUS).setValue(STATUS.CANCELLED);
    sheet.getRange(found.rowIndex, RES_COL.CANCELLED_AT).setValue(new Date().toISOString());

    return {
      ok: true,
      message: '予約をキャンセルしました。',
      reservation: cancelInfo_(data)
    };
  } catch (e) {
    return { ok: false, message: 'キャンセル処理でエラーが発生しました: ' + e.message };
  } finally {
    lock.releaseLock();
  }
}

/** キャンセル結果表示用に予約概要を抜き出す。 */
function cancelInfo_(data) {
  return {
    roomName: String(data[RES_COL.ROOM_NAME - 1]),
    date: formatDateCell_(data[RES_COL.DATE - 1]),
    periodLabel: String(data[RES_COL.PERIOD_LABEL - 1]),
    start: formatTimeCell_(data[RES_COL.START - 1]),
    end: formatTimeCell_(data[RES_COL.END - 1]),
    name: String(data[RES_COL.NAME - 1])
  };
}

// ===== 管理画面の認証（ログイン → 短期トークン → サーバー検証）=====
// セキュリティ方針:
//   - パスワードはクライアントに配信しない。資格情報は Script Properties
//     （ADMIN_ID / ADMIN_PASS）に保持し、照合はサーバー側 verifyAdmin_ でのみ行う。
//   - ログイン成功時に HMAC 署名付きの短期トークンを発行（ADMIN_TOKEN_TTL_MS）。
//   - 管理用データ取得・キャンセルは、有効なトークンがないと実行できない
//     （verifyAdminToken_ で毎回検証）。
//   ただし GAS の Web アプリ自体は関数単位の権限制御を持たないため、本番では
//   管理デプロイを限定公開にする運用が前提（README の「アクセス制御」を参照）。

/** 管理者の資格情報を Script Properties から取得（未設定時は既定値）。 */
function getAdminCredentials_() {
  var props = PropertiesService.getScriptProperties();
  return {
    id: props.getProperty(PROP.ADMIN_ID) || DEFAULT_ADMIN_ID,
    pass: props.getProperty(PROP.ADMIN_PASS) || DEFAULT_ADMIN_PASS
  };
}

/** ID・パスワードを照合する（サーバー内部専用。クライアントへは配信しない）。 */
function verifyAdmin_(id, pass) {
  var cred = getAdminCredentials_();
  return String(id) === cred.id && String(pass) === cred.pass;
}

/** トークン署名用シークレットを取得（未設定時は生成して保存）。 */
function adminTokenSecret_() {
  var props = PropertiesService.getScriptProperties();
  var s = props.getProperty(PROP.ADMIN_TOKEN_SECRET);
  if (!s) {
    s = generateToken_();
    props.setProperty(PROP.ADMIN_TOKEN_SECRET, s);
  }
  return s;
}

/** 有効期限(ミリ秒)を含む HMAC 署名付きトークンを生成する。 */
function signAdminToken_(expMillis) {
  var raw = 'exp=' + expMillis;
  var sig = Utilities.base64EncodeWebSafe(
    Utilities.computeHmacSha256Signature(raw, adminTokenSecret_()));
  return Utilities.base64EncodeWebSafe(raw) + '.' + sig;
}

/** トークンの署名と有効期限を検証する。 */
function verifyAdminToken_(token) {
  if (!token) return false;
  var parts = String(token).split('.');
  if (parts.length !== 2) return false;
  var raw;
  try {
    raw = Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString('UTF-8');
  } catch (e) {
    return false;
  }
  var expectedSig = Utilities.base64EncodeWebSafe(
    Utilities.computeHmacSha256Signature(raw, adminTokenSecret_()));
  if (expectedSig !== parts[1]) return false;
  var m = raw.match(/^exp=(\d+)$/);
  if (!m) return false;
  return parseInt(m[1], 10) > new Date().getTime();
}

/**
 * 管理画面ログイン。資格情報が正しければ短期トークンを返す。
 * クライアント（google.script.run）から呼ばれる公開関数。
 * @return {Object} 成功時 { ok:true, token, expiresAt }、失敗時 { ok:false, message }
 */
function adminLogin(id, pass) {
  if (!verifyAdmin_(id, pass)) {
    return { ok: false, message: '管理者IDまたはパスワードが正しくありません。' };
  }
  var exp = new Date().getTime() + ADMIN_TOKEN_TTL_MS;
  return { ok: true, token: signAdminToken_(exp), expiresAt: exp };
}

// ===== 管理画面（予約管理）=====

/** セル値を数値 or null に正規化する（空文字・非数値は null）。料金・概算合計の表示用。 */
function numOrNull_(v) {
  if (typeof v === 'number') return v;
  if (v === '' || v == null) return null;
  var n = Number(v);
  return isNaN(n) ? null : n;
}

/**
 * 管理画面用に全予約レコードを取得する（有効・キャンセル含む）。
 * 有効な管理トークンが無いと実行できない。
 * 戻り値の構造は preview/mock.js の MockServer.getReservationsForAdmin と一致させる。
 * @param {string} token - adminLogin で発行した管理トークン
 * @return {Object} { ok:true, reservations:[...] } または { ok:false, message }
 */
function getReservationsForAdmin(token) {
  if (!verifyAdminToken_(token)) {
    return { ok: false, authError: true, message: 'ログインが必要です（セッションの有効期限切れの可能性があります）。再度ログインしてください。' };
  }
  try {
    var sheet = getReservationsSheet_();
    var values = sheet.getDataRange().getValues();
    var list = [];
    for (var i = 1; i < values.length; i++) {
      var row = values[i];
      if (!row[RES_COL.ID - 1]) continue;
      list.push({
        id: String(row[RES_COL.ID - 1]),
        roomId: String(row[RES_COL.ROOM_ID - 1]),
        roomName: String(row[RES_COL.ROOM_NAME - 1]),
        date: formatDateCell_(row[RES_COL.DATE - 1]),
        period: String(row[RES_COL.PERIOD - 1]),
        periodLabel: String(row[RES_COL.PERIOD_LABEL - 1]),
        start: formatTimeCell_(row[RES_COL.START - 1]),
        end: formatTimeCell_(row[RES_COL.END - 1]),
        name: String(row[RES_COL.NAME - 1]),
        address: String(row[RES_COL.ADDRESS - 1] || ''),
        phone: String(row[RES_COL.PHONE - 1] || ''),
        email: String(row[RES_COL.EMAIL - 1] || ''),
        eventName: String(row[RES_COL.EVENT_NAME - 1] || ''),
        content: String(row[RES_COL.CONTENT - 1] || ''),
        attendees: numOrNull_(row[RES_COL.ATTENDEES - 1]),
        price: numOrNull_(row[RES_COL.PRICE - 1]),
        extFront: sanitizeHours_(row[RES_COL.EXT_FRONT - 1]),
        extBack: sanitizeHours_(row[RES_COL.EXT_BACK - 1]),
        hvacLabel: String(row[RES_COL.HVAC - 1] || HVAC_MODE_LABELS.none),
        admissionCharged: String(row[RES_COL.ADMISSION_CHARGED - 1] || '') === '徴収する',
        admissionFee: numOrNull_(row[RES_COL.ADMISSION_FEE - 1]),
        admissionSurcharge: numOrNull_(row[RES_COL.ADMISSION_SURCHARGE - 1]),
        total: numOrNull_(row[RES_COL.TOTAL - 1]),
        status: String(row[RES_COL.STATUS - 1]),
        createdAt: String(row[RES_COL.CREATED_AT - 1] || ''),
        cancelledAt: String(row[RES_COL.CANCELLED_AT - 1] || '')
      });
    }
    // 日付昇順 → 同日は開始時刻昇順で並べる。
    list.sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      var sa = toMinutes_(a.start), sb = toMinutes_(b.start);
      return (sa == null ? 0 : sa) - (sb == null ? 0 : sb);
    });
    return { ok: true, reservations: list };
  } catch (e) {
    return { ok: false, message: '予約一覧の取得でエラーが発生しました: ' + e.message };
  }
}

/** 予約 ID から予約行を探す。@return {Object|null} { rowIndex, data, sheet } */
function findReservationById_(id) {
  if (!id) return null;
  var sheet = getReservationsSheet_();
  var values = sheet.getDataRange().getValues();
  for (var i = 1; i < values.length; i++) {
    if (String(values[i][RES_COL.ID - 1]) === String(id)) {
      return { rowIndex: i + 1, data: values[i], sheet: sheet };
    }
  }
  return null;
}

/**
 * 管理画面から予約 ID 指定でキャンセルする（cancelReservationByToken の管理版）。
 * 有効な管理トークンが無いと実行できない。
 * スプレッドシートを cancelled にし、対応するカレンダー予定を削除する。
 * 戻り値の構造は preview/mock.js の MockServer.adminCancelReservation と一致させる。
 * @param {string} token - adminLogin で発行した管理トークン
 * @param {string} reservationId
 */
function adminCancelReservation(token, reservationId) {
  if (!verifyAdminToken_(token)) {
    return { ok: false, authError: true, message: 'ログインが必要です（セッションの有効期限切れの可能性があります）。再度ログインしてください。' };
  }
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
  } catch (e) {
    return { ok: false, message: 'ただいま混み合っています。少し時間をおいて再度お試しください。' };
  }

  try {
    var found = findReservationById_(reservationId);
    if (!found) {
      return { ok: false, message: '対象の予約が見つかりませんでした。' };
    }

    var data = found.data;
    if (String(data[RES_COL.STATUS - 1]) === STATUS.CANCELLED) {
      return {
        ok: false,
        already: true,
        message: 'この予約はすでにキャンセル済みです。',
        reservation: cancelInfo_(data)
      };
    }

    deleteCalendarEvent_(String(data[RES_COL.EVENT_ID - 1]));

    var sheet = found.sheet;
    sheet.getRange(found.rowIndex, RES_COL.STATUS).setValue(STATUS.CANCELLED);
    sheet.getRange(found.rowIndex, RES_COL.CANCELLED_AT).setValue(new Date().toISOString());

    return {
      ok: true,
      message: '予約をキャンセルしました。',
      reservation: cancelInfo_(data)
    };
  } catch (e) {
    return { ok: false, message: 'キャンセル処理でエラーが発生しました: ' + e.message };
  } finally {
    lock.releaseLock();
  }
}

// ===== URL / メール =====

/** キャンセル URL を組み立てる。公開中の Web アプリ URL に ?action=cancel&token=... を付与。 */
function buildCancelUrl_(token) {
  var base = ScriptApp.getService().getUrl();
  var sep = base.indexOf('?') >= 0 ? '&' : '?';
  return base + sep + 'action=cancel&token=' + encodeURIComponent(token);
}

/** 予約確認メールを送信する。キャンセル URL も本文に記載する。 */
function sendConfirmationMail_(reservation, cancelUrl) {
  var subject = '【' + FACILITY.name + '】会議室予約を受け付けました';
  var basePriceLine = (typeof reservation.price === 'number')
    ? ('基本料金: ' + reservation.price.toLocaleString() + ' 円（税込）')
    : '基本料金: 窓口にてご確認ください';

  var body = [
    reservation.name + ' 様',
    '',
    'このたびは ' + FACILITY.name + ' をご利用いただきありがとうございます。',
    '以下の内容で予約を受け付けました。',
    '',
    '■ 予約内容',
    '部屋: ' + reservation.roomName,
    '日付: ' + reservation.date,
    '区分: ' + reservation.periodLabel + '（' + reservation.start + '〜' + reservation.end + '）',
    '',
    '■ 申込者情報',
    'お名前（団体名）: ' + (reservation.name || ''),
    '住所: ' + (reservation.address || ''),
    '連絡先電話番号: ' + (reservation.phone || ''),
    'メールアドレス: ' + (reservation.email || ''),
    '行事名: ' + (reservation.eventName || ''),
    '内容: ' + (reservation.content || ''),
    '予定参加人数: ' + ((reservation.attendees != null) ? reservation.attendees + ' 名' : ''),
    '',
    '■ 料金概算（税込）',
    basePriceLine
  ]
    .concat(extrasMailLines_(reservation.extras))
    .concat([
      '予約ID: ' + reservation.id,
      '',
      '■ キャンセルはこちら',
      cancelUrl,
      '',
      '※料金は概算です。入場料割増は含みますが、附属設備等は含みません。最終金額は窓口でご確認ください。',
      '※このメールは送信専用です。お問い合わせは ' + FACILITY.tel + ' まで。',
      FACILITY.name
    ])
    .join('\n');

  MailApp.sendEmail(reservation.email, subject, body);
}

/**
 * 確認メール／カレンダー説明に入れる延長・冷暖房・概算合計の行を生成する。
 * @param {Object} extras - computeExtrasBreakdown_ の戻り値
 * @return {Array<string>}
 */
function extrasMailLines_(extras) {
  extras = extras || {};
  var lines = [];

  if (extras.extHours > 0) {
    var parts = [];
    if (extras.frontHours > 0) parts.push('前延長 ' + extras.frontHours + '時間');
    if (extras.backHours > 0) parts.push('後延長 ' + extras.backHours + '時間');
    lines.push('延長: ' + parts.join(' / ') + '（' + yenStr_(extras.extCost) + '）');
  } else {
    lines.push('延長: なし');
  }

  if (extras.hvacMode === 'use') {
    lines.push('冷暖房費: 使用する（' + yenStr_(extras.hvacCost) + '：' +
      yenStr_(extras.hvacUnit) + '/時 × ' + extras.hvacHours + '時間' +
      '＝区分' + extras.periodH + '時間＋延長' + extras.extHours + '時間）');
  } else if (extras.hvacMode === 'onsite') {
    lines.push('冷暖房費: 当日決める（当日決定・別途' +
      (typeof extras.hvacUnit === 'number' ? ' ' + yenStr_(extras.hvacUnit) + '/時' : '') + '）');
  } else {
    lines.push('冷暖房費: 使用しない');
  }

  // 入場料割増（基準＝基本区分料金。延長・冷暖房・附属設備は対象外）。
  if (extras.admissionCharged && extras.admissionSurcharge > 0) {
    lines.push('入場料割増: 徴収あり（入場料 ' + yenStr_(extras.admissionFee) + ' × ' +
      Math.round(extras.admissionRate * 100) + '％：基本区分料金 ' + yenStr_(extras.base) +
      ' が対象）＝ ' + yenStr_(extras.admissionSurcharge));
  } else {
    lines.push('入場料割増: 徴収なし');
  }

  lines.push('概算合計: ' + yenStr_(extras.total) + '（税込' +
    (extras.hvacMode === 'onsite' ? '・冷暖房費を除く' : '') + '）');
  return lines;
}

// ===== キャンセルページ描画（doGet から呼ばれる） =====

function renderCancelPage_(token) {
  var result = cancelReservationByToken(token);

  var template = HtmlService.createTemplateFromFile('Cancel');
  template.result = result;
  template.facilityName = FACILITY.name;
  template.homeUrl = ScriptApp.getService().getUrl();
  return template
    .evaluate()
    .setTitle(FACILITY.name + ' 予約キャンセル')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}
