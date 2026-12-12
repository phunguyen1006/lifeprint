'use strict';

const {Clutter, Gtk, Pango, St} = imports.gi;

const TASKS_MODES = {today: 'Today', open: 'Open', done: 'Done'};

function addBoxChild(parent, child, props) {
    if (typeof parent.add === 'function') parent.add(child, props);
    else parent.add_actor(child);
}

function formatDurationMs(ms) {
    const mins = Math.round((Number(ms) || 0) / 60000);
    if (mins <= 0) return '';
    if (mins < 60) return mins + 'm';
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m ? `${h}h ${m}m` : `${h}h`;
}

function projectMap(projects) {
    const map = Object.create(null);
    for (const p of (projects || [])) {
        map[p.id] = {
            id: p.id,
            title: p.title || 'Inbox',
            color: p.color || '#90BBA5',
            openCount: p.openCount || 0,
            totalCount: p.totalCount || 0
        };
    }
    if (!map.INBOX_PROJECT) {
        map.INBOX_PROJECT = {id: 'INBOX_PROJECT', title: 'Inbox', color: '#90BBA5', openCount: 0, totalCount: 0};
    }
    return map;
}

function subtaskCounts(items) {
    const counts = Object.create(null);
    for (const t of (items || [])) {
        if (!t.parentId) continue;
        if (!counts[t.parentId]) counts[t.parentId] = {total: 0, done: 0};
        counts[t.parentId].total++;
        if (t.isDone) counts[t.parentId].done++;
    }
    return counts;
}

function filterTasks(items, viewMode, projectFilter, today) {
    const roots = (items || []).filter(t => !t.parentId);
    const byProject = (!projectFilter || projectFilter === 'ALL')
        ? roots
        : roots.filter(t => (t.projectId || 'INBOX_PROJECT') === projectFilter);
    if (viewMode === 'done') return byProject.filter(t => t.isDone);
    if (viewMode === 'today') return byProject.filter(t => !t.isDone && t.dueDay && t.dueDay <= today);
    return byProject.filter(t => !t.isDone);
}

function overdueGroups(items) {
    const groups = new Map();
    for (const task of items) {
        const key = JSON.stringify([task.projectId, task.title.trim().toLocaleLowerCase()]);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(task);
    }
    return [...groups].map(([key,tasks]) => ({key,tasks}));
}

class TasksView {
    constructor(callbacks) {
        // callbacks: {onAcquireFocus, onReleaseFocus, onAddTask, onToggleTask, onMoveProject, onToggleTrack, onSelectProject}
        this.callbacks = callbacks;
        this.selectedProject = 'ALL';
        this.composeProjectId = 'INBOX_PROJECT';
        this.composeDueToday = true;
        this.sidebarKey = '';
        this.listKey = '';
        this.projects = [];
        this.currentTaskId = '';
        this.apiConnected = false;
        this.query = '';
        this.pageSize = 80;
        this.expandedGroups = new Set();
        this.inspectedTaskId = null;
        this.listButtons = new Map();

        this.actor = new St.BoxLayout({vertical: true, style_class: 'lp-tasks-root', x_expand: true, y_expand: true});
        this.mainRow = new St.BoxLayout({style_class: 'lp-tasks-main', x_expand: true, y_expand: true});
        addBoxChild(this.actor, this.mainRow, {expand: true, x_fill: true, y_fill: true});

        // Left Sidebar: All + Projects with authentic SP colors
        this.sidebar = new St.BoxLayout({vertical:true, style_class:'lp-tasks-sidebar', y_align:Clutter.ActorAlign.START});
        this.sidebarScroll = new St.ScrollView({
            hscrollbar_policy: Gtk.PolicyType.NEVER,
            vscrollbar_policy: Gtk.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            x_expand: true,
            y_expand: true
        });
        this.sidebarList = new St.BoxLayout({vertical: true, style_class: 'lp-tasks-proj-list'});
        this.sidebarScroll.add_actor(this.sidebarList);
        addBoxChild(this.sidebar, this.sidebarScroll, {expand:false, x_fill:true, y_fill:false});
        this.mainRow.add_actor(this.sidebar);

        // Right Pane: Quick Add Composer + Checklist + Status Footer
        this.pane = new St.BoxLayout({vertical: true, style_class: 'lp-tasks-pane', x_expand: true, y_expand: true});
        addBoxChild(this.mainRow, this.pane, {expand: true, x_fill: true, y_fill: true});

        const header = new St.BoxLayout({style_class:'lp-list-head'});
        this.viewLabel = new St.Label({style_class:'lp-heading', x_expand:true, y_align:Clutter.ActorAlign.CENTER});
        const find = new St.Button({style_class:'lp-button lp-action', can_focus:true, accessible_name:'Find tasks'});
        find.set_child(new St.Icon({icon_name:'system-search-symbolic', icon_size:14, icon_type:St.IconType.SYMBOLIC}));
        find.connect('clicked', () => this.search.visible ? this.closeSearch() : this.openSearch());
        header.add_actor(this.viewLabel);
        header.add_actor(find);
        this.pane.add_actor(header);
        this.search = new St.Entry({hint_text:'Find tasks in this view…', accessible_name:'Find tasks in this view',
            style_class:'lp-task-entry lp-task-search', visible:false, can_focus:true});
        const searchText = this.search.clutter_text;
        searchText.set_single_line_mode(true);
        searchText.connect('text-changed', () => {
            this.query = this.search.get_text().trim().toLocaleLowerCase();
            this.pageSize = 80;
            this._refreshList();
        });
        searchText.connect('key-press-event', (_actor,event) => {
            if (event.get_key_symbol() !== Clutter.KEY_Escape) return Clutter.EVENT_PROPAGATE;
            this.closeSearch();
            find.grab_key_focus();
            return Clutter.EVENT_STOP;
        });
        searchText.connect('key-focus-in', () => this.callbacks.onAcquireFocus?.(searchText));
        searchText.connect('key-focus-out', () => this.callbacks.onReleaseFocus?.());
        this.pane.add_actor(this.search);

        this.composer = new St.BoxLayout({style_class: 'lp-task-composer'});
        this.entry = new St.Entry({
            hint_text: 'Add a task…',
            accessible_name: 'Task title. Press Enter to add.',
            can_focus: true,
            x_expand: true,
            style_class: 'lp-task-entry'
        });
        const ct = this.entry.clutter_text;
        ct.set_single_line_mode(true);
        ct.connect('button-press-event', () => {
            this.callbacks.onAcquireFocus?.(ct);
            return Clutter.EVENT_PROPAGATE;
        });
        ct.connect('key-focus-in', () => this.callbacks.onAcquireFocus?.(ct));
        ct.connect('key-focus-out', () => this.callbacks.onReleaseFocus?.(this.entry));
        ct.connect('activate', () => this._submitEntry());
        ct.connect('key-press-event', (_a, ev) => {
            if (ev.get_key_symbol() === Clutter.KEY_Escape) {
                this.addBtn.grab_key_focus();
                this.callbacks.onReleaseFocus?.(this.entry);
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        this.projPickBtn = new St.Button({style_class: 'lp-button lp-task-pick-proj', can_focus: true, accessible_name: 'Select project'});
        const pickRow = new St.BoxLayout({style_class: 'lp-cal-pill-inner'});
        this.pickDot = new St.Widget({style_class: 'lp-cal-dot', y_align: Clutter.ActorAlign.CENTER});
        this.pickLabel = new St.Label({text: 'Inbox', y_align: Clutter.ActorAlign.CENTER});
        pickRow.add_actor(this.pickDot);
        pickRow.add_actor(this.pickLabel);
        this.projPickBtn.set_child(pickRow);
        this.projPickBtn.connect('clicked', () => this._cycleComposeProject());

        this.dueChipBtn = new St.Button({
            style_class: 'lp-button lp-task-due-chip lp-active',
            can_focus: true,
            accessible_name: 'Schedule for today'
        });
        this.dueChipBtn.set_child(new St.Label({text: 'Today', y_align: Clutter.ActorAlign.CENTER}));
        this.dueChipBtn.connect('clicked', () => {
            this.composeDueToday = !this.composeDueToday;
            this._syncComposerChrome();
        });

        this.addBtn = new St.Button({style_class: 'lp-button lp-task-add-btn lp-active', can_focus: true, accessible_name: 'Add task'});
        this.addBtn.set_child(new St.Label({text: '+ Add', y_align: Clutter.ActorAlign.CENTER}));
        this.addBtn.connect('clicked', () => this._submitEntry());

        addBoxChild(this.composer, this.entry, {expand: true, x_fill: true, y_align: Clutter.ActorAlign.CENTER});
        this.composer.add_actor(this.projPickBtn);
        this.composer.add_actor(this.dueChipBtn);
        this.composer.add_actor(this.addBtn);
        this.pane.add_actor(this.composer);

        this.listScroll = new St.ScrollView({
            hscrollbar_policy: Gtk.PolicyType.NEVER,
            vscrollbar_policy: Gtk.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            x_expand: true,
            y_expand: true
        });
        this.taskList = new St.BoxLayout({vertical: true, style_class: 'lp-tasks-list'});
        this.listScroll.add_actor(this.taskList);
        addBoxChild(this.pane, this.listScroll, {expand: true, x_fill: true, y_fill: true});

        this.footer = new St.BoxLayout({style_class: 'lp-tasks-footer'});
        this.statusText = new St.Label({text: '', style_class: 'lp-muted lp-task-status', x_expand: true});
        this.statusText.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this.footer.add_child(this.statusText);
        this.pane.insert_child_below(this.footer, this.listScroll);
    }

    _submitEntry() {
        const draft = this.entry.get_text();
        const title = draft.trim();
        if (!title || this.submitting) return;
        const clear = () => {
            if (this.addBtn && this.entry.get_text() === draft) this.entry.set_text('');
        };
        const request = this.callbacks.onAddTask?.(title, this.composeProjectId, this.composeDueToday);
        if (!request || typeof request.then !== 'function') {
            if (request !== false) clear();
            return;
        }
        this.submitting = true;
        this.addBtn.reactive = false;
        request.then(ok => { if (ok) clear(); }, () => {}).finally(() => {
            this.submitting = false;
            if (this.addBtn) this.addBtn.reactive = true;
        });
    }

    openSearch() {
        this.search.show();
        this.callbacks.onAcquireFocus?.(this.search.clutter_text);
        this._refreshList();
    }

    closeSearch() {
        this.search.hide();
        this.search.set_text('');
        this.callbacks.onReleaseFocus?.();
        this._refreshList();
    }

    _refreshList() {
        if (this.lastOpts) this.update(this.lastOpts);
    }

    _cycleComposeProject() {
        if (!this.projects.length) return;
        const idx = this.projects.findIndex(p => p.id === this.composeProjectId);
        const next = this.projects[(idx + 1) % this.projects.length];
        if (next) {
            this.composeProjectId = next.id;
            this._syncComposerChrome();
        }
    }

    _syncComposerChrome() {
        const map = projectMap(this.projects);
        const p = map[this.composeProjectId] || map.INBOX_PROJECT;
        this.pickDot.set_style(`background-color:${p.color};`);
        this.pickLabel.set_text(p.title);
        this.projPickBtn.accessible_name = 'Project ' + p.title + ' · change project';
        this.dueChipBtn.accessible_name = this.composeDueToday ? 'Due today · click to remove date' : 'No due date · click to use today';
        this.dueChipBtn.get_child().set_text(this.composeDueToday ? 'Today' : 'No date');
        const cls = 'lp-button lp-task-due-chip' + (this.composeDueToday ? ' lp-active' : '');
        if (this.dueChipBtn._lpCls !== cls) {
            this.dueChipBtn._lpCls = cls;
            this.dueChipBtn.set_style_class_name(cls);
        }
    }

    _buildSidebar(projects, items, today, maxHeightCss) {
        const allOpen = (items || []).filter(t => !t.parentId && !t.isDone).length;
        const todayOpen = (items || []).filter(t => !t.parentId && !t.isDone && t.dueDay && t.dueDay <= today).length;
        const key = JSON.stringify([this.selectedProject, allOpen, todayOpen, maxHeightCss,
            projects.map(p => [p.id, p.title, p.color, p.openCount])]);
        if (key === this.sidebarKey) return;
        this.sidebarKey = key;
        this.sidebarScroll.set_style(`max-height:${Math.max(100, maxHeightCss)}px;`);
        this.sidebarList.destroy_all_children();

        const makeItem = (id, labelText, count, dotColor) => {
            const active = this.selectedProject === id;
            const btn = new St.Button({
                style_class: 'lp-button lp-proj-item' + (active ? ' lp-active' : ''),
                can_focus: true,
                x_expand: true, x_fill:true,
                accessible_name: labelText
            });
            const row = new St.BoxLayout({style_class: 'lp-proj-row', x_expand: true});
            if (dotColor) {
                const dot = new St.Widget({style_class: 'lp-cal-dot', y_align: Clutter.ActorAlign.CENTER});
                dot.set_style(`background-color:${dotColor};`);
                row.add_actor(dot);
            }
            const nameLbl = new St.Label({text: labelText, style_class: 'lp-proj-name', x_expand: true, y_align: Clutter.ActorAlign.CENTER});
            nameLbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            const cntLbl = new St.Label({text: String(count), style_class: 'lp-muted lp-proj-cnt', y_align: Clutter.ActorAlign.CENTER});
            addBoxChild(row, nameLbl, {expand: true, x_fill: true});
            row.add_actor(cntLbl);
            btn.set_child(row);
            row.x_align = Clutter.ActorAlign.FILL;
            btn.connect('clicked', () => {
                this.selectedProject = id;
                this.pageSize = 80;
                if (id !== 'ALL') this.composeProjectId = id;
                this._syncComposerChrome();
                this.callbacks.onSelectProject?.(id);
            });
            this.sidebarList.add_actor(btn);
        };

        makeItem('ALL', 'All projects', allOpen, null);
        const sep = new St.Widget({style_class: 'lp-cal-divider'});
        this.sidebarList.add_actor(sep);
        for (const p of projects) {
            makeItem(p.id, p.title, p.openCount, p.color);
        }
    }

    _buildTaskRow(task, pMap, subs, today, apiConnected, isDemo, theme) {
        const proj = pMap[task.projectId] || pMap.INBOX_PROJECT;
        const tracking = this.currentTaskId && this.currentTaskId === task.id;
        const row = new St.BoxLayout({
            style_class: 'lp-task-row' + (task.isDone ? ' lp-task-row-done' : '') + (tracking ? ' lp-task-tracking' : ''),
            x_expand: true
        });

        // Minimalist theme-aware checkbox (zero vertical side-bar clutter)
        const checkBtn = new St.Button({
            style_class: 'lp-task-check' + (task.isDone ? ' lp-task-check-done' : ''),
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
            accessible_name: (task.isDone ? 'Reopen ' : 'Complete ') + task.title
        });
        if (theme && task.isDone && theme.inkHex && theme.bgHex) {
            checkBtn.set_style(`background-color:${theme.inkHex}; border-color:${theme.inkHex}; color:${theme.bgHex};`);
        } else if (theme?.mutedHex && !task.isDone) {
            checkBtn.set_style(`border-color:${theme.mutedHex};`);
        }
        checkBtn.set_child(new St.Label({
            text: task.isDone ? '✓' : '',
            style_class: 'lp-task-check-glyph',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER
        }));
        checkBtn.connect('clicked', () => this.callbacks.onToggleTask?.(task));
        row.add_actor(checkBtn);

        // Task title + subtle badges
        const mid = new St.BoxLayout({vertical: true, x_expand: true, style_class: 'lp-task-mid', y_align: Clutter.ActorAlign.CENTER});
        const titleLbl = new St.Label({
            text: task.title,
            style_class: 'lp-task-title' + (task.isDone ? ' lp-task-title-done' : ''),
            x_align:Clutter.ActorAlign.START
        });
        titleLbl.clutter_text.line_wrap = true;
        titleLbl.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        const detailsBtn = new St.Button({style_class:'lp-button lp-task-title-button', y_align:Clutter.ActorAlign.CENTER,
            x_expand:true, x_fill:true, accessible_name:'Inspect ' + task.title, can_focus:true});
        detailsBtn.set_child(titleLbl);
        detailsBtn.connect('clicked', () => {
            this.inspectedTaskId = this.inspectedTaskId === task.id ? null : task.id;
            this._refreshList();
            this.listButtons.get(task.id)?.grab_key_focus();
        });
        detailsBtn.connect('key-press-event', (_actor,event) => {
            if (event.get_key_symbol() !== Clutter.KEY_Escape || !this.inspectedTaskId) return Clutter.EVENT_PROPAGATE;
            this.inspectedTaskId = null;
            this._refreshList();
            this.listButtons.get(task.id)?.grab_key_focus();
            return Clutter.EVENT_STOP;
        });
        this.listButtons.set(task.id, detailsBtn);
        mid.add_actor(detailsBtn);
        addBoxChild(row, mid, {expand: true, x_fill: true});

        // Right badges: subtask count, due day, time spent, clickable project pill, track toggle
        const meta = new St.BoxLayout({style_class: 'lp-task-meta', y_align: Clutter.ActorAlign.CENTER});
        const sub = subs[task.id];
        if (sub && sub.total > 0) {
            meta.add_actor(new St.Label({text: `${sub.done}/${sub.total}`, style_class: 'lp-muted lp-task-chip', y_align: Clutter.ActorAlign.CENTER}));
        }
        if (task.dueDay && (this.mode !== 'today' || task.isDone)) {
            const dueLbl = task.dueDay === today ? 'Today' : (task.dueDay < today && !task.isDone ? 'Overdue' : task.dueDay.slice(5));
            meta.add_actor(new St.Label({
                text: dueLbl,
                style_class: 'lp-task-date' + (dueLbl === 'Overdue' ? ' lp-task-overdue' : ''),
                y_align: Clutter.ActorAlign.CENTER
            }));
        }
        const dur = formatDurationMs(task.timeSpent);
        if (tracking || task.pending || dur) {
            meta.add_actor(new St.Label({text: tracking ? 'Tracking' : task.pending ? 'Pending' : dur, style_class: 'lp-muted lp-task-time', y_align: Clutter.ActorAlign.CENTER}));
        }
        if (this.projects.length > 1) {
            const pBtn = new St.Button({
                style_class: 'lp-button lp-task-proj-tag',
                can_focus: true,
                accessible_name: 'Move task to another project'
            });
            const pRow = new St.BoxLayout({style_class: 'lp-cal-pill-inner'});
            const pDot = new St.Widget({style_class: 'lp-cal-dot', y_align: Clutter.ActorAlign.CENTER});
            pDot.set_style(`background-color:${proj.color};`);
            pRow.add_actor(pDot);
            const pName = new St.Label({text: proj.title, style_class:'lp-muted lp-task-project-name', y_align:Clutter.ActorAlign.CENTER});
            pName.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            pName.visible = !this.compact;
            pBtn.accessible_name = 'Move ' + task.title + ' · ' + proj.title;
            pRow.add_actor(pName);
            pBtn.set_child(pRow);
            pBtn.connect('clicked', () => {
                const idx = this.projects.findIndex(p => p.id === proj.id);
                const nextProj = this.projects[(idx + 1) % this.projects.length];
                if (nextProj && nextProj.id !== proj.id) this.callbacks.onMoveProject?.(task, nextProj);
            });
            meta.add_actor(pBtn);
        }
        if (!task.isDone && (apiConnected || isDemo)) {
            const trkBtn = new St.Button({
                style_class: 'lp-button lp-task-track-btn' + (tracking ? ' lp-active' : ''),
                can_focus: true,
                accessible_name: tracking ? 'Stop timer' : 'Start timer'
            });
            trkBtn.set_child(new St.Icon({icon_name:tracking ? 'media-playback-stop-symbolic' : 'media-playback-start-symbolic', icon_size:13, icon_type:St.IconType.SYMBOLIC}));
            trkBtn.connect('clicked', () => this.callbacks.onToggleTrack?.(task, tracking));
            meta.add_actor(trkBtn);
        }
        row.add_actor(meta);
        return row;
    }

    _addTask(task, pMap, subs, today, isDemo, theme) {
        this.taskList.add_actor(this._buildTaskRow(task, pMap, subs, today, this.apiConnected, isDemo, theme));
        if (this.inspectedTaskId !== task.id) return;
        const project = pMap[task.projectId] || pMap.INBOX_PROJECT;
        const detail = new St.BoxLayout({vertical:true, style_class:'lp-task-detail'});
        const facts = [
            project.title, task.dueDay ? 'Due ' + task.dueDay : 'No due date',
            task.isDone ? 'Completed' : 'Open',
            formatDurationMs(task.timeSpent) ? formatDurationMs(task.timeSpent) + ' tracked' : '',
            formatDurationMs(task.timeEstimate) ? formatDurationMs(task.timeEstimate) + ' estimated' : '',
        ].filter(Boolean).join(' · ');
        const line = new St.Label({text:facts, style_class:'lp-muted'});
        line.clutter_text.line_wrap = true;
        line.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        detail.add_actor(line);
        this.taskList.add_actor(detail);
    }

    update(opts) {
        this.lastOpts = opts;
        const {mode, today, tasksData, theme, width, height, uiScale} = opts;
        const data = tasksData || {};
        this.projects = data.projects && data.projects.length
            ? data.projects
            : [{id: 'INBOX_PROJECT', title: 'Inbox', color: '#90BBA5', openCount: 0, totalCount: 0}];
        if (!this.projects.some(p => p.id === this.composeProjectId)) {
            this.composeProjectId = this.projects[0].id;
        }
        if (this.selectedProject !== 'ALL' && !this.projects.some(p => p.id === this.selectedProject)) {
            this.selectedProject = 'ALL';
        }
        this.currentTaskId = data.currentTaskId || '';
        this.apiConnected = Boolean(data.apiConnected);
        const isDemo = data.mode === 'demo';
        this._syncComposerChrome();

        const ui = uiScale || 1;
        const stacked = width < Math.round(540 * ui);
        this.mainRow.vertical = stacked;
        this.compact = width < 650 * ui;
        this.mode = mode;
        const sideW = stacked ? width : Math.max(Math.round(156 * ui), Math.min(Math.round(214 * ui), Math.round(width * 0.20)));
        const paneW = stacked ? width : Math.max(220, width - sideW - Math.ceil(14 * ui));
        const bodyCss = Math.max(120, Math.floor(height / ui));
        const sideCss = stacked ? Math.min(125, Math.floor(bodyCss * 0.34)) : Math.max(120, bodyCss - 8);
        const chrome = this.search.visible ? 146 : 110;
        const listCss = stacked ? Math.max(100, bodyCss - sideCss - chrome) : Math.max(120, bodyCss - chrome);

        this.sidebar.set_width(sideW);
        this.pane.set_width(paneW);
        this._buildSidebar(this.projects, data.items || [], today, sideCss);
        this.listScroll.set_style(`max-height:${listCss}px;`);

        const pMap = projectMap(this.projects);
        const subs = subtaskCounts(data.items || []);
        const filtered = filterTasks(data.items || [], mode, this.selectedProject, today).filter(task =>
            !this.query || `${task.title} ${pMap[task.projectId]?.title || ''}`.toLocaleLowerCase().includes(this.query));
        const shown = filtered.slice(0, this.pageSize);
        const project = pMap[this.selectedProject];
        this.viewLabel.set_text(`${project?.title || 'All projects'} · ${filtered.length} ${filtered.length === 1 ? 'task' : 'tasks'}`);

        const listKey = JSON.stringify([
            mode, today, this.selectedProject, theme?.id, this.currentTaskId, this.apiConnected, isDemo, listCss, paneW,
            this.query, this.pageSize, filtered.length, [...this.expandedGroups], this.inspectedTaskId,
            shown.map(t => [t.id, t.title, t.projectId, t.isDone, t.dueDay, t.timeSpent, t.pending, subs[t.id],
                t.id === this.inspectedTaskId ? t.timeEstimate : null])
        ]);
        if (listKey !== this.listKey) {
            this.listKey = listKey;
            this.taskList.destroy_all_children();
            this.listButtons.clear();
            const addTask = t => this._addTask(t,pMap,subs,today,isDemo,theme);
            const addHeading = text => this.taskList.add_actor(new St.Label({text, style_class:'lp-heading lp-list-section'}));
            if (!shown.length) {
                const msg = this.query ? 'No tasks match your search.'
                    : mode === 'today' ? 'Nothing due today. Add a task or browse Open.'
                    : mode === 'done' ? 'No completed tasks in this project.' : 'No open tasks in this project.';
                this.taskList.add_actor(new St.Label({text:msg, style_class:'lp-muted lp-cal-empty-msg'}));
            } else if (mode === 'today') {
                const due = shown.filter(task => task.dueDay === today);
                const overdue = shown.filter(task => task.dueDay < today);
                if (due.length) {
                    addHeading('Due today');
                    due.forEach(addTask);
                }
                if (overdue.length) {
                    addHeading('Overdue');
                    for (const {key,tasks} of overdueGroups(overdue)) {
                        if (tasks.length === 1) { addTask(tasks[0]); continue; }
                        const expanded = this.expandedGroups.has(key) || tasks.some(task => task.id === this.currentTaskId);
                        const group = new St.Button({
                            accessible_name:`${expanded ? 'Collapse' : 'Show'} ${tasks.length} overdue tasks titled ${tasks[0].title}`,
                            style_class:'lp-button lp-task-group',can_focus:true,x_expand:true,x_fill:true});
                        const title = new St.Label({text:`${tasks[0].title} · ${tasks.length} overdue`,
                            x_align:Clutter.ActorAlign.START});
                        title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                        group.set_child(title);
                        if (tasks.some(task => task.id === this.currentTaskId)) { group.reactive = false; group.can_focus = false; }
                        group.connect('clicked', () => {
                            if (tasks.some(task => task.id === this.currentTaskId)) return;
                            if (expanded) this.expandedGroups.delete(key);
                            else this.expandedGroups.add(key);
                            this._refreshList();
                            this.listButtons.get(key)?.grab_key_focus();
                        });
                        this.listButtons.set(key,group);
                        this.taskList.add_actor(group);
                        if (expanded) tasks.forEach(addTask);
                    }
                }
            } else shown.forEach(addTask);
            if (filtered.length > shown.length) {
                const more = new St.Button({label:`Show more · ${filtered.length - shown.length} remaining`,
                    style_class:'lp-button lp-task-group',can_focus:true,x_fill:true});
                more.get_child().x_align = Clutter.ActorAlign.START;
                more.connect('clicked', () => {
                    const firstNew = filtered[this.pageSize]?.id;
                    this.pageSize += 80;
                    this._refreshList();
                    this.listButtons.get(firstNew)?.grab_key_focus();
                });
                this.taskList.add_actor(more);
            }
        }

        let status = '';
        if (isDemo) status = 'Demo · interactive preview (not saved)';
        else if (data.attention?.length) {
            const ids = data.attention.map(op => '#' + op.seq).join(', ');
            status = `Needs attention · ${ids} · ${data.attention[0].error}`;
        } else if (data.retryingOps) status = `Retrying · ${data.retryingOps} waiting for Super Productivity`;
        else if (data.apiConnected) status = data.pendingOps ? `Pending · ${data.pendingOps} change(s)` : '';
        else if (data.apiError) status = data.apiError + (data.pendingOps ? ` · ${data.pendingOps} queued offline` : '');
        else if (data.pendingOps) status = `Offline queue · ${data.pendingOps} pending change${data.pendingOps === 1 ? '' : 's'} for Super Productivity`;
        else if (data.apiConfigured) status = 'Offline backup view · open Super Productivity for live sync';
        else status = 'Backup preview · Enable Local REST API in SP → General → Misc Settings for 2-way sync';
        this.statusText.set_text(status);
        this.footer.visible = Boolean(status);
    }

    dispose() { this.addBtn = null; this.listButtons.clear(); }
}

module.exports = {
    TASKS_MODES,
    TasksView,
    formatDurationMs,
    overdueGroups,
    projectMap,
    subtaskCounts,
    filterTasks
};
