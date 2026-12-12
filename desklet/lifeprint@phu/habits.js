'use strict';

const Cairo = imports.cairo;
const {Clutter, Gtk, Pango, St} = imports.gi;
const Cal = require('./calendar');

const HABITS_MODES = {
    checklist: 'Checklist',
    week: 'Week',
    streaks: 'Streaks',
    heatmap: 'Heatmap'
};

const WEEKDAY_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const COUNTER_GOALS = [1, 2, 3, 5, 8];
const TIMER_GOALS_MS = [900000, 1800000, 2700000, 3600000];

function addBoxChild(parent, child, props) {
    if (typeof parent.add === 'function') parent.add(child, props);
    else parent.add_actor(child);
}

function shiftIsoDay(dayStr, delta) {
    const [y, m, d] = String(dayStr || '2026-01-01').split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + delta));
    return dt.toISOString().slice(0, 10);
}

function isoWeekdayShort(dayStr) {
    const [y, m, d] = String(dayStr || '2026-01-01').split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    return WEEKDAY_SHORT[(dt.getUTCDay() + 6) % 7];
}

function isDurationHabit(habitOrType, threshold = 0, value = 0) {
    const type = typeof habitOrType === 'string' ? habitOrType : habitOrType?.type;
    if (type === 'StopWatch') return true;
    if (type === 'RepeatedCountdownReminder') {
        const minV = Number(typeof habitOrType === 'object' ? habitOrType?.streakMinValue : threshold) || 0;
        return minV >= 60000 || Number(value) >= 60000;
    }
    return false;
}

function formatHabitValue(type, val, minVal = 0) {
    const n = Number(val) || 0;
    if (isDurationHabit(type, minVal, n)) {
        if (n <= 0) return '0m';
        const mins = Math.round(n / 60000);
        if (mins < 60) return `${mins}m`;
        const h = Math.floor(mins / 60);
        const m = mins % 60;
        return m > 0 ? `${h}h ${m}m` : `${h}h`;
    }
    return String(n);
}

function stepSizeForHabit(h) {
    return isDurationHabit(h) ? 900000 : 1;
}

function hexToRgb(raw) {
    const m = /^#?([0-9a-fA-F]{6})$/.exec(String(raw || '').trim());
    if (!m) return null;
    const n = parseInt(m[1], 16);
    return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255];
}

function paintHabitHeatmap(cr, width, height, opts) {
    const {range, today, habit, theme, cellSize = 9, cellGap = 3, scale = 1,
        radius = 2, showAxes = true, fontSize = 11, stretch = false, maxHeight = 0} = opts;
    const minVal = Math.max(1, habit?.streakMinValue || 1);
    const days = habit?.days || {};
    const cuts = [0, Math.max(0, minVal - 1), minVal, minVal * 2];
    const tc = Cal.themeColors(theme, Boolean(theme?.light));
    const accent = theme?.monoAccent || tc.ink;
    const grid = Cal.rangeGeometry(range, width, cellSize, cellGap, scale, maxHeight, stretch, radius, showAxes);
    const cells = Cal.calendarCells(grid);

    const cutsByYear = {};
    for (const d of Object.keys(days)) cutsByYear[d.slice(0, 4)] = cuts;
    if (range?.start) cutsByYear[range.start.slice(0, 4)] = cuts;
    if (range?.end) cutsByYear[range.end.slice(0, 4)] = cuts;

    let values = null;
    if (range.mode !== 'year') {
        values = {};
        for (const d of Cal.rangeDates(range)) {
            if (d > today) continue;
            const v = Number(days[d] || 0);
            values[d] = {
                text: v > 0 ? formatHabitValue(habit?.type, v, minVal) : '—',
                dim: !(v > 0)
            };
        }
    }

    Cal.paint(cr, grid, cells, {
        range,
        accent,
        light: Boolean(theme?.light),
        theme,
        cuts,
        cutsByYear,
        days,
        values,
        radius,
        today,
        fontSize,
        scale,
        darkerLevels: false
    });
    return grid;
}

class HabitsView {
    constructor(callbacks = {}) {
        this.callbacks = callbacks || {};
        this.composerOpen = false;
        this.composeType = 'ClickCounter';
        this.composeGoalIdx = 0;
        this.lastOpts = null;
        this.archivedOpen = false;

        this.actor = new St.BoxLayout({vertical: true, style_class: 'lp-habits-root', x_expand: true, y_expand: true});

        this.summaryRow = new St.BoxLayout({style_class: 'lp-habits-bar'});
        this.summaryTitle = new St.Label({text: 'Habits', style_class: 'lp-heading', y_align: Clutter.ActorAlign.CENTER});
        this.summaryCount = new St.Label({text: '', style_class: 'lp-muted lp-total', x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        this.newHabitBtn = new St.Button({
            style_class: 'lp-button lp-habit-new-btn',
            can_focus: true,
            accessible_name: 'Create habit'
        });
        this.newHabitBtn.set_child(new St.Label({text: '+ Habit', y_align: Clutter.ActorAlign.CENTER}));
        this.newHabitBtn.connect('clicked', () => {
            this.composerOpen = !this.composerOpen;
            this._syncComposerChrome();
            if (this.lastOpts) {
                const ui = this.lastOpts.uiScale || 1;
                const h = this.lastOpts.height || 420;
                const listH = Math.max(100, Math.round(h / ui) - (this.composerOpen ? 76 : 36));
                this.scroll.set_style(`max-height:${listH}px;`);
            }
            if (this.composerOpen) {
                this.callbacks.onAcquireFocus?.(this.entry.clutter_text);
            } else {
                this.callbacks.onReleaseFocus?.(this.entry);
            }
        });

        this.summaryRow.add_actor(this.summaryTitle);
        addBoxChild(this.summaryRow, this.summaryCount, {expand: true, x_fill: true});
        this.summaryRow.add_actor(this.newHabitBtn);
        this.archiveBtn = new St.Button({label:'Archived', style_class:'lp-button lp-habit-new-btn',
            can_focus:true, visible:false, accessible_name:'Show archived habits'});
        this.archiveBtn.connect('clicked', () => {
            this.archivedOpen = !this.archivedOpen;
            if (this.lastOpts) this.update(this.lastOpts);
        });
        this.summaryRow.add_actor(this.archiveBtn);
        this.actor.add_actor(this.summaryRow);

        // Collapsible Quick Add Habit bar matching Tasks composer ergonomics
        this.composer = new St.BoxLayout({style_class: 'lp-task-composer lp-habit-composer', visible: false});
        this.entry = new St.Entry({
            hint_text: 'Habit name…',
            accessible_name: 'Habit name. Press Enter to save.',
            can_focus: true,
            x_expand: true,
            style_class: 'lp-task-entry'
        });
        const ct = this.entry.clutter_text;
        ct.set_single_line_mode(true);
        ct.connect('button-press-event', () => {
            this.callbacks.onAcquireFocus?.(this.entry.clutter_text);
            return Clutter.EVENT_PROPAGATE;
        });
        ct.connect('key-focus-in', () => this.callbacks.onAcquireFocus?.(this.entry.clutter_text));
        ct.connect('key-focus-out', () => this.callbacks.onReleaseFocus?.(this.entry));
        ct.connect('activate', () => this._submitHabit());
        ct.connect('key-press-event', (_a, ev) => {
            if (ev.get_key_symbol() === Clutter.KEY_Escape) {
                this.composerOpen = false;
                this._syncComposerChrome();
                this.callbacks.onReleaseFocus?.(this.entry);
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        this.typeBtn = new St.Button({style_class: 'lp-button lp-task-due-chip', can_focus: true, accessible_name: 'Habit type'});
        this.typeLbl = new St.Label({text: 'Counter', y_align: Clutter.ActorAlign.CENTER});
        this.typeBtn.set_child(this.typeLbl);
        this.typeBtn.connect('clicked', () => {
            this.composeType = this.composeType === 'ClickCounter' ? 'StopWatch' : 'ClickCounter';
            this.composeGoalIdx = 0;
            this._syncComposerChrome();
        });

        this.goalBtn = new St.Button({style_class: 'lp-button lp-task-due-chip', can_focus: true, accessible_name: 'Daily goal target'});
        this.goalLbl = new St.Label({text: 'Goal: 1', y_align: Clutter.ActorAlign.CENTER});
        this.goalBtn.set_child(this.goalLbl);
        this.goalBtn.connect('clicked', () => {
            const list = this.composeType === 'StopWatch' ? TIMER_GOALS_MS : COUNTER_GOALS;
            this.composeGoalIdx = (this.composeGoalIdx + 1) % list.length;
            this._syncComposerChrome();
        });

        this.addBtn = new St.Button({style_class: 'lp-button lp-task-add-btn lp-active', can_focus: true, accessible_name: 'Save habit'});
        this.addBtn.set_child(new St.Label({text: '+ Add', y_align: Clutter.ActorAlign.CENTER}));
        this.addBtn.connect('clicked', () => this._submitHabit());

        addBoxChild(this.composer, this.entry, {expand: true, x_fill: true, y_align: Clutter.ActorAlign.CENTER});
        this.composer.add_actor(this.typeBtn);
        this.composer.add_actor(this.goalBtn);
        this.composer.add_actor(this.addBtn);
        this.actor.add_actor(this.composer);

        this.scroll = new St.ScrollView({
            hscrollbar_policy: Gtk.PolicyType.NEVER,
            vscrollbar_policy: Gtk.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            x_expand: true,
            y_expand: true
        });
        this.list = new St.BoxLayout({vertical: true, style_class: 'lp-habits-list'});
        this.scroll.add_actor(this.list);
        addBoxChild(this.actor, this.scroll, {expand: true, x_fill: true, y_fill: true});
        this.lastKey = '';
        this.canvases = [];
    }

    _composeGoalValue() {
        const list = this.composeType === 'StopWatch' ? TIMER_GOALS_MS : COUNTER_GOALS;
        return list[this.composeGoalIdx % list.length];
    }

    _syncComposerChrome() {
        this.composer.visible = Boolean(this.composerOpen);
        this.newHabitBtn.set_style_class_name(
            'lp-button lp-habit-new-btn' + (this.composerOpen ? ' lp-active' : '')
        );
        this.typeLbl.set_text(this.composeType === 'StopWatch' ? 'Timer' : 'Counter');
        const g = this._composeGoalValue();
        this.goalLbl.set_text('Goal: ' + formatHabitValue(this.composeType, g, g));
    }

    _submitHabit() {
        const title = (this.entry.get_text() || '').trim();
        if (!title) return;
        const type = this.composeType;
        const goal = this._composeGoalValue();
        this.entry.set_text('');
        this.composerOpen = false;
        this._syncComposerChrome();
        this.callbacks.onReleaseFocus?.(this.entry);
        this.callbacks.onAddHabit?.(title, type, goal);
    }

    _clearCanvases() {
        this.canvases = [];
        this.list.destroy_all_children();
    }

    _btn(opts) {
        return new St.Button(opts);
    }

    _buildCheckButton(habit, doneToday, dayStr, theme) {
        const btn = this._btn({
            style_class: 'lp-task-check lp-habit-check' + (doneToday ? ' lp-task-check-done' : ''),
            can_focus: true,
            accessible_name: (doneToday ? 'Uncheck ' : 'Check ') + habit.title + ' for ' + dayStr,
            y_align: Clutter.ActorAlign.CENTER
        });
        const lbl = new St.Label({
            text: doneToday ? '✓' : '',
            style_class: 'lp-task-check-glyph',
            y_align: Clutter.ActorAlign.CENTER
        });
        btn.set_child(lbl);
        if (doneToday && theme?.inkHex && theme?.bgHex) {
            btn.set_style(`background-color:${theme.inkHex}; border-color:${theme.inkHex}; color:${theme.bgHex};`);
        }
        btn.connect('clicked', () => this.callbacks.onToggleHabit?.(habit, dayStr));
        return btn;
    }

    _buildStepControls(habit, today, theme, compact = false) {
        const box = new St.BoxLayout({style_class: 'lp-habit-steppers', y_align: Clutter.ActorAlign.CENTER});
        const step = stepSizeForHabit(habit);
        const stepLabel = isDurationHabit(habit) ? '15m' : '1';
        const curVal = Number((habit.days && habit.days[today]) ?? habit.todayValue ?? 0);

        const minusBtn = this._btn({
            style_class: 'lp-button lp-habit-step-btn',
            can_focus: curVal > 0,
            reactive: curVal > 0,
            accessible_name: `Decrease ${habit.title} by ${stepLabel}`
        });
        minusBtn.set_child(new St.Label({text: '−', y_align: Clutter.ActorAlign.CENTER}));
        if (curVal <= 0) minusBtn.set_opacity(95);
        minusBtn.connect('clicked', () => {
            if (curVal > 0) this.callbacks.onStepHabit?.(habit, -step, today);
        });

        const plusBtn = this._btn({
            style_class: 'lp-button lp-habit-step-btn',
            can_focus: true,
            accessible_name: `Increase ${habit.title} by ${stepLabel}`
        });
        plusBtn.set_child(new St.Label({text: isDurationHabit(habit) && !compact ? '+15m' : '+', y_align: Clutter.ActorAlign.CENTER}));
        plusBtn.connect('clicked', () => this.callbacks.onStepHabit?.(habit, step, today));

        box.add_actor(minusBtn);
        box.add_actor(plusBtn);

        if (habit.source === 'local' && !compact) {
            const archiveBtn = this._btn({
                style_class: 'lp-button lp-habit-step-btn lp-muted',
                can_focus: true,
                accessible_name: `Archive habit ${habit.title}`
            });
            archiveBtn.set_child(new St.Icon({icon_name:'mail-archive-symbolic', icon_size:12, icon_type:St.IconType.SYMBOLIC}));
            archiveBtn.connect('clicked', () => this.callbacks.onSetHabitEnabled?.(habit, false));
            box.add_actor(archiveBtn);
        }
        return box;
    }

    _applyDotStyle(btn, val, minVal, isToday, theme) {
        const done = val >= minVal;
        const partial = !done && val > 0;
        const tc = Cal.themeColors(theme, Boolean(theme?.light));
        const inkHex = theme?.inkHex || (theme?.light ? '#14161A' : '#EDEFF2');
        const accentHex = theme?.binaryOnly ? inkHex : (theme?.defaultAccentHex || inkHex);
        const borderCol = isToday ? inkHex : (theme?.borderHex || (theme?.light ? '#CBD5E1' : '#334155'));
        if (done) {
            btn.set_style(`background-color:${theme?.binaryOnly ? inkHex : accentHex}; border-color:${theme?.binaryOnly ? inkHex : accentHex};`);
        } else if (partial) {
            const alpha = theme?.light ? 'rgba(37, 99, 235, 0.42)' : 'rgba(123, 167, 225, 0.45)';
            const bgCol = theme?.monoAccent ? `rgba(160,160,160,0.45)` : alpha;
            btn.set_style(`background-color:${bgCol}; border-color:${borderCol};`);
        } else {
            const emptyBg = theme?.light ? 'rgba(0,0,0,0.06)' : 'rgba(255,255,255,0.07)';
            btn.set_style(`background-color:${emptyBg}; border-color:${borderCol};`);
        }
        if (tc && isToday && !done) {
            btn.add_style_class_name('lp-habit-dot-today');
        }
    }

    _renderChecklist(items, today, theme, compactWidth) {
        const days7 = Array.from({length: 7}, (_, i) => shiftIsoDay(today, i - 6));
        const show7dDots = compactWidth >= 360;

        for (const h of items) {
            const minVal = Math.max(1, h.streakMinValue || 1);
            const days = h.days || {};
            const todayVal = Number(days[today] ?? h.todayValue ?? 0);
            const doneToday = todayVal >= minVal;

            const row = new St.BoxLayout({style_class: 'lp-task-row lp-habit-check-row', x_expand: true});
            row.add_actor(this._buildCheckButton(h, doneToday, today, theme));

            const mid = new St.BoxLayout({vertical: true, style_class: 'lp-task-mid', x_expand: true});
            const titleLbl = new St.Label({text: h.title, style_class: 'lp-heading', y_align: Clutter.ActorAlign.CENTER});
            titleLbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            mid.add_actor(titleLbl);

            const todayPart = formatHabitValue(h.type, todayVal, minVal);
            const goalPart = formatHabitValue(h.type, minVal, minVal);
            const progressTxt = doneToday ? `${todayPart} done` : `${todayPart} / ${goalPart}`;
            const metaParts = [progressTxt];
            if (h.isTrackStreaks !== false && h.currentStreak) metaParts.push(`${h.currentStreak}d streak`);
            mid.add_actor(new St.Label({
                text: metaParts.join(' · '),
                style_class: 'lp-muted lp-task-meta'
            }));
            addBoxChild(row, mid, {expand: true, x_fill: true});

            if (show7dDots) {
                const strip = new St.BoxLayout({style_class: 'lp-habit-7d-strip', y_align: Clutter.ActorAlign.CENTER});
                for (const d of days7) {
                    const dv = Number(days[d] || 0);
                    const dot = this._btn({
                        style_class: 'lp-habit-dot-btn',
                        can_focus: true,
                        accessible_name: `${h.title} · ${d}: ${formatHabitValue(h.type, dv, minVal)}`
                    });
                    this._applyDotStyle(dot, dv, minVal, d === today, theme);
                    dot.connect('clicked', () => this.callbacks.onToggleHabit?.(h, d));
                    const col = new St.BoxLayout({vertical:true, style_class:'lp-habit-history-day'});
                    col.add_actor(new St.Label({text:isoWeekdayShort(d).slice(0, 2),
                        style_class:d === today ? 'lp-heading' : 'lp-muted', x_align:Clutter.ActorAlign.CENTER}));
                    col.add_actor(dot);
                    strip.add_actor(col);
                }
                row.add_actor(strip);
            }

            row.add_actor(this._buildStepControls(h, today, theme, false));
            this.list.add_actor(row);
        }
    }

    _renderWeekMatrix(items, today, theme) {
        const days7 = Array.from({length: 7}, (_, i) => shiftIsoDay(today, i - 6));

        const headRow = new St.BoxLayout({style_class: 'lp-habit-grid-head', x_expand: true});
        const hCol = new St.Label({text: 'Habit', style_class: 'lp-muted lp-habit-grid-name', x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        addBoxChild(headRow, hCol, {expand: true, x_fill: true});
        for (const d of days7) {
            const wdLbl = new St.Label({
                text: d === today ? 'Today' : `${isoWeekdayShort(d)}\n${d.slice(8)}`,
                style_class: (d === today ? 'lp-heading' : 'lp-muted') + ' lp-habit-grid-col-lbl',
                y_align: Clutter.ActorAlign.CENTER
            });
            headRow.add_actor(wdLbl);
        }
        headRow.add_actor(new St.Label({text: '7d', style_class: 'lp-muted lp-habit-grid-score-lbl', y_align: Clutter.ActorAlign.CENTER}));
        this.list.add_actor(headRow);

        const inkHex = theme?.inkHex || (theme?.light ? '#14161A' : '#EDEFF2');
        const bgHex = theme?.bgHex || (theme?.light ? '#FFFFFF' : '#0D0D0E');
        const accentHex = theme?.binaryOnly ? inkHex : (theme?.defaultAccentHex || inkHex);

        for (const h of items) {
            const minVal = Math.max(1, h.streakMinValue || 1);
            const days = h.days || {};
            const row = new St.BoxLayout({style_class: 'lp-task-row lp-habit-grid-row', x_expand: true});

            const nameWrap = new St.BoxLayout({vertical: true, style_class: 'lp-habit-grid-name', x_expand: true, y_align: Clutter.ActorAlign.CENTER});
            const nameLbl = new St.Label({text: h.title, style_class: 'lp-heading'});
            nameLbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            const goalLbl = new St.Label({
                text: `Goal ${formatHabitValue(h.type, minVal, minVal)} · ${h.currentStreak}d`,
                style_class: 'lp-muted lp-task-meta'
            });
            nameWrap.add_actor(nameLbl);
            nameWrap.add_actor(goalLbl);
            addBoxChild(row, nameWrap, {expand: true, x_fill: true});

            let weekDone = 0;
            for (const d of days7) {
                const dv = Number(days[d] || 0);
                const done = dv >= minVal;
                const partial = !done && dv > 0;
                if (done) weekDone++;

                const cell = this._btn({
                    style_class: 'lp-button lp-habit-grid-cell' + (done ? ' lp-active' : ''),
                    can_focus: true,
                    accessible_name: `${h.title} · ${d} · ${formatHabitValue(h.type, dv, minVal)}`
                });
                const txt = done
                    ? (dv > minVal ? formatHabitValue(h.type, dv, minVal) : '✓')
                    : (partial ? formatHabitValue(h.type, dv, minVal) : '·');
                cell.set_child(new St.Label({text: txt, y_align: Clutter.ActorAlign.CENTER}));

                if (done) {
                    cell.set_style(`background-color:${theme?.binaryOnly ? inkHex : accentHex}; color:${bgHex}; border-color:${theme?.binaryOnly ? inkHex : accentHex};`);
                } else if (partial) {
                    cell.set_style(`border-color:${accentHex};`);
                }
                cell.connect('clicked', () => this.callbacks.onToggleHabit?.(h, d));
                row.add_actor(cell);
            }

            const pct = Math.round(weekDone / 7 * 100);
            const scoreLbl = new St.Label({
                text: `${weekDone}/7\n${pct}%`,
                style_class: 'lp-muted lp-habit-grid-score-lbl',
                y_align: Clutter.ActorAlign.CENTER
            });
            row.add_actor(scoreLbl);
            this.list.add_actor(row);
        }
    }

    _renderStreaks(items, today, theme, width, ui) {
        const doneCount = items.filter(h => Number((h.days && h.days[today]) ?? h.todayValue ?? 0) >= Math.max(1, h.streakMinValue || 1)).length;
        const bestCur = items.reduce((m, h) => Math.max(m, h.currentStreak || 0), 0);
        const bestAll = items.reduce((m, h) => Math.max(m, h.longestStreak || h.currentStreak || 0), 0);
        const todayPct = items.length ? Math.round(doneCount / items.length * 100) : 0;

        const statsStrip = new St.BoxLayout({style_class: 'lp-habit-stats-strip', x_expand: true});
        for (const [k, v] of [
            ['Today', `${doneCount}/${items.length} (${todayPct}%)`],
            ['Active Best', `${bestCur}d`],
            ['Record Streak', `${bestAll}d`]
        ]) {
            const pill = new St.BoxLayout({vertical: true, style_class: 'lp-habit-stat-pill', x_expand: true});
            pill.add_actor(new St.Label({text: k, style_class: 'lp-muted lp-task-meta'}));
            pill.add_actor(new St.Label({text: v, style_class: 'lp-heading'}));
            addBoxChild(statsStrip, pill, {expand: true, x_fill: true});
        }
        this.list.add_actor(statsStrip);

        const days30 = Array.from({length: 30}, (_, i) => shiftIsoDay(today, i - 29));
        const show30Bar = Math.max(180, width - Math.ceil(28 * ui));

        for (const h of items) {
            const minVal = Math.max(1, h.streakMinValue || 1);
            const days = h.days || {};
            const todayVal = Number(days[today] ?? h.todayValue ?? 0);
            const doneToday = todayVal >= minVal;
            const done30 = days30.filter(d => Number(days[d] || 0) >= minVal).length;
            const rate30 = Math.round(done30 / 30 * 100);
            const longest = Math.max(h.longestStreak || 0, h.currentStreak || 0);

            const card = new St.BoxLayout({vertical: true, style_class: 'lp-section lp-habit-section', x_expand: true});
            const head = new St.BoxLayout({style_class: 'lp-section-head'});
            head.add_actor(this._buildCheckButton(h, doneToday, today, theme));

            const titleCol = new St.BoxLayout({vertical: true, style_class: 'lp-task-mid', x_expand: true});
            const titleLbl = new St.Label({text: h.title, style_class: 'lp-heading'});
            titleLbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            const subLbl = new St.Label({
                text: `Streak ${h.currentStreak}d · Best ${longest}d · ${done30}/30d (${rate30}%) · ${h.totalDays} active`,
                style_class: 'lp-muted lp-task-meta'
            });
            titleCol.add_actor(titleLbl);
            titleCol.add_actor(subLbl);
            addBoxChild(head, titleCol, {expand: true, x_fill: true});
            head.add_actor(this._buildStepControls(h, today, theme, true));
            card.add_actor(head);

            // Clean 30-day completion bar rendered in Cairo for exact theme alignment
            const stripH = 16;
            const barCanvas = new St.DrawingArea({width: show30Bar, height: stripH, style_class: 'lp-habit-canvas'});
            barCanvas.connect('repaint', area => {
                const cr = area.get_context();
                const ink = hexToRgb(theme?.inkHex);
                const fillRgb = (theme?.binaryOnly ? ink : hexToRgb(theme?.defaultAccentHex)) ||
                    (theme?.light ? [0.15, 0.39, 0.92] : [0.48, 0.65, 0.88]);
                const gap = 2;
                const cellW = Math.max(4, Math.floor((show30Bar - gap * 29) / 30));
                for (let i = 0; i < 30; i++) {
                    const dv = Number(days[days30[i]] || 0);
                    const x = i * (cellW + gap);
                    if (dv >= minVal) {
                        cr.setSourceRGB(fillRgb[0], fillRgb[1], fillRgb[2]);
                    } else if (dv > 0) {
                        cr.setSourceRGBA(fillRgb[0], fillRgb[1], fillRgb[2], 0.42);
                    } else {
                        cr.setSourceRGBA(theme?.light ? 0 : 1, theme?.light ? 0 : 1, theme?.light ? 0 : 1, 0.09);
                    }
                    cr.rectangle(x, 2, cellW, stripH - 4);
                    cr.fill();
                }
                cr.$dispose();
            });
            this.canvases.push(barCanvas);
            card.add_actor(barCanvas);
            this.list.add_actor(card);
        }
    }

    _renderHeatmaps(items, opts) {
        const {
            range, today, theme, cellSize = 9, cellGap = 3, scale = 1,
            radius = 2, showAxes = true, fontSize = 11, stretch = false, width = 620, uiScale = 1
        } = opts;
        const ui = uiScale || 1;
        const activeRange = range || Cal.rangeFor('year', today);
        const plotW = Math.max(180, width - Math.ceil(12 * ui));
        const maxH = activeRange.mode === 'year' ? 0 : Math.round(92 * scale);

        for (const h of items) {
            const minVal = Math.max(1, h.streakMinValue || 1);
            const days = h.days || {};
            const todayVal = Number(days[today] ?? h.todayValue ?? 0);
            const doneToday = todayVal >= minVal;
            const section = new St.BoxLayout({vertical: true, style_class: 'lp-section lp-habit-section', x_expand: true});

            const head = new St.BoxLayout({style_class: 'lp-section-head'});
            const left = new St.BoxLayout({style_class: 'lp-source', x_expand: true, y_align: Clutter.ActorAlign.CENTER});
            left.add_actor(this._buildCheckButton(h, doneToday, today, theme));
            const titleLbl = new St.Label({text: h.title, style_class: 'lp-heading', y_align: Clutter.ActorAlign.CENTER});
            titleLbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            left.add_actor(titleLbl);
            addBoxChild(head, left, {expand: true, x_fill: true});

            const todayPart = doneToday
                ? formatHabitValue(h.type, todayVal, minVal)
                : `${formatHabitValue(h.type, todayVal, minVal)}/${formatHabitValue(h.type, minVal, minVal)}`;
            const rightText = `${todayPart} today · ${h.currentStreak}d streak · ${h.totalDays} active`;
            head.add_actor(new St.Label({text: rightText, style_class: 'lp-total', y_align: Clutter.ActorAlign.CENTER}));
            head.add_actor(this._buildStepControls(h, today, theme, true));
            section.add_actor(head);

            const grid = Cal.rangeGeometry(activeRange, plotW, cellSize, cellGap, scale, maxH, stretch, radius, showAxes);
            const canvas = new St.DrawingArea({width: grid.width, height: grid.height, style_class: 'lp-habit-canvas'});
            canvas.connect('repaint', area => {
                const cr = area.get_context();
                paintHabitHeatmap(cr, grid.width, grid.height, {
                    range: activeRange,
                    today,
                    habit: h,
                    theme,
                    cellSize,
                    cellGap,
                    scale,
                    radius,
                    showAxes,
                    fontSize,
                    stretch,
                    maxHeight: maxH
                });
                cr.$dispose();
            });
            this.canvases.push(canvas);
            section.add_actor(canvas);
            this.list.add_actor(section);
        }
    }

    update(opts) {
        this.lastOpts = opts;
        const {mode = 'checklist', range, today, habitsData, theme, cellSize = 9, cellGap = 3, scale = 1,
            radius = 2, showAxes = true, fontSize = 11, stretch = false, width = 620, height = 420, uiScale = 1} = opts;
        const ui = uiScale || 1;
        const data = habitsData || {};
        const items = data.items || [];
        const doneCount = data.summary?.completedTodayCount || 0;
        const totalCount = data.summary?.enabledCount || items.length;
        this.summaryCount.set_text(`${doneCount} of ${totalCount} complete`);
        this.summaryTitle?.set_text('Today');
        const archived = data.archived || [];
        if (!archived.length) this.archivedOpen = false;
        if (this.archiveBtn) {
            this.archiveBtn.visible = archived.length > 0;
            this.archiveBtn.get_child().set_text(this.archivedOpen ? 'Back to habits' : 'Archived');
            this.archiveBtn.accessible_name = this.archivedOpen ? 'Back to habits' : 'Show archived habits';
        }
        this._syncComposerChrome();

        const activeRange = range || Cal.rangeFor('year', today);
        const listH = Math.max(100, Math.round(height / ui) - (this.composerOpen ? 76 : 36));
        this.scroll.set_style(`max-height:${listH}px;`);

        const key = JSON.stringify([
            mode, activeRange.mode, activeRange.start, activeRange.end, today, theme?.id, this.archivedOpen, archived,
            Math.round(width), cellSize, cellGap, Math.round(scale * 100), radius, showAxes,
            items.map(h => [
                h.id, h.title, h.type, h.source, h.isTrackStreaks, h.streakMinValue, h.todayValue, h.currentStreak, h.longestStreak, h.totalDays,
                Object.entries(h.days || {}).sort((a, b) => a[0] < b[0] ? -1 : 1).slice(-35)
            ])
        ]);
        if (key === this.lastKey) return;
        this.lastKey = key;
        this._clearCanvases();

        if (this.archivedOpen) {
            for (const habit of archived) {
                const restore = new St.Button({label:'Restore ' + habit.title, can_focus:true,
                    accessible_name:'Restore habit ' + habit.title, style_class:'lp-button lp-task-group'});
                restore.connect('clicked', () => this.callbacks.onSetHabitEnabled?.(habit, true));
                this.list.add_actor(restore);
            }
            return;
        }
        if (!items.length) {
            this.list.add_actor(new St.Label({
                text: 'No enabled habits yet. Click "+ Habit" above or enable Simple Habits in Super Productivity.',
                style_class: 'lp-muted lp-habit-empty'
            }));
            return;
        }

        if (mode === 'week') {
            this._renderWeekMatrix(items, today, theme);
        } else if (mode === 'streaks') {
            this._renderStreaks(items, today, theme, width, ui);
        } else if (mode === 'heatmap') {
            this._renderHeatmaps(items, opts);
        } else {
            this._renderChecklist(items, today, theme, width);
        }
    }

    dispose() {
        this._clearCanvases();
        this.actor.destroy();
    }
}

module.exports = {HABITS_MODES, formatHabitValue, paintHabitHeatmap, HabitsView};
