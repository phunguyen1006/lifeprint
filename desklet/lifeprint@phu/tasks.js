'use strict';

const {Clutter, GLib, Gtk, Pango, St} = imports.gi;

const UI=require('./workspace');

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

function filterTasks(items, viewMode, projectFilter, today, day=today) {
    const roots = (items || []).filter(t => !t.parentId);
    const byProject = (!projectFilter || projectFilter === 'ALL')
        ? roots
        : roots.filter(t => (t.projectId || 'INBOX_PROJECT') === projectFilter);
    if (day !== today) return byProject.filter(t => {
        const completed = t.isDone && t.doneDay === day;
        const due = !t.isDone && t.dueDay === day;
        return viewMode === 'done' ? completed : viewMode === 'open' ? due : due || completed;
    });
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
        this.rows = new Map();
        this.pendingRows = [];

        this.actor = new St.BoxLayout({vertical: true, style_class: 'lp-tasks-root', x_expand: true, y_expand: true});
        this.mainRow = new St.BoxLayout({style_class: 'lp-tasks-main', x_expand: true, y_expand: true});
        addBoxChild(this.actor, this.mainRow, {expand: true, x_fill: true, y_fill: true});

        // The project filter opens on demand and keeps provider colors.
        this.sidebar = UI.inspector('lp-tasks-sidebar');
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
        this.sidebar.hide();

        // Keep the composer at the same height as Habits.
        this.pane = new St.BoxLayout({vertical: true, style_class: 'lp-tasks-pane', x_expand: true, y_expand: true});
        addBoxChild(this.mainRow, this.pane, {expand: true, x_fill: true, y_fill: true});

        const header = new St.BoxLayout({style_class:'lp-list-head'});
        this.viewLabel = new St.Label({style_class:'lp-heading', x_expand:true, y_align:Clutter.ActorAlign.CENTER});
        const find = new St.Button({style_class:'lp-button lp-action', can_focus:true, accessible_name:'Find tasks'});
        find.set_child(new St.Icon({icon_name:'system-search-symbolic', icon_size:14, icon_type:St.IconType.SYMBOLIC}));
        find.connect('clicked', () => this.search.visible ? this.closeSearch() : this.openSearch());
        header.add_actor(this.viewLabel);
        this.projectButton=UI.control('Projects','Filter by project',()=>{
            this.sidebar.visible=!this.sidebar.visible;
            this._refreshList();
        },'lp-button lp-quiet-action');
        header.add_actor(this.projectButton);
        header.add_actor(find);
        this.pane.add_actor(header);
        this.pane.add_actor(this.sidebar);
        this.details=UI.inspector();
        this.detailsList=new St.BoxLayout({vertical:true,style_class:'lp-side-body'});
        this.detailsScroll=UI.scroll(this.detailsList);
        UI.add(this.details,this.detailsScroll,true);
        this.mainRow.add_actor(this.details);
        this.search = new St.Entry({hint_text:'Find tasks in this view…', accessible_name:'Find tasks in this view',
            style_class:'lp-task-entry lp-task-search', visible:false, can_focus:true});
        const searchText = this.search.clutter_text;
        searchText.set_single_line_mode(true);
        searchText.connect('text-changed', () => {
            this.query = this.search.get_text().trim().toLocaleLowerCase();
            this.pageSize = 80;
            if (this.searchTimer) GLib.source_remove(this.searchTimer);
            this.searchTimer=0;
            if (!this.query) this._refreshList();
            else this.searchTimer=GLib.timeout_add(GLib.PRIORITY_DEFAULT,90,()=>{
                this.searchTimer=0;
                this._refreshList();
                return GLib.SOURCE_REMOVE;
            });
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

        Object.assign(this,UI.quickAdd('task',this.callbacks,()=>this._submitEntry()));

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
        this.actor.connect('notify::mapped',()=>this._queueRows());
        addBoxChild(this.pane, this.listScroll, {expand: true, x_fill: true, y_fill: true});

        this.footer = new St.BoxLayout({style_class: 'lp-tasks-footer'});
        this.statusText = new St.Label({text: '', style_class: 'lp-muted lp-task-status', x_expand: true});
        this.statusText.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this.footer.add_child(this.statusText);
        this.pane.add_actor(this.footer);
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
        if (this.pickColor!==p.color) {
            this.pickColor=p.color;
            this.pickDot.set_style(`background-color:${p.color};`);
        }
        this.pickLabel.set_text(p.title);
        this.projPickBtn.accessible_name = 'Project ' + p.title + ' · change project';
        const due = this.day && this.day !== this.lastOpts?.today ? this.day : 'Today';
        this.dueChipBtn.accessible_name = this.composeDueToday ? 'Due '+due+' · click to remove date' : 'Schedule for '+due;
        this.dueChipBtn.get_child().set_text(this.composeDueToday ? due : 'No date');
        const cls = 'lp-button lp-task-due-chip' + (this.composeDueToday ? ' lp-active' : '');
        if (this.dueChipBtn._lpCls !== cls) {
            this.dueChipBtn._lpCls = cls;
            this.dueChipBtn.set_style_class_name(cls);
        }
    }

    _buildSidebar(projects, items, maxHeightCss) {
        const counts=new Map();
        for (const task of items) {
            const id=task.projectId || 'INBOX_PROJECT';
            counts.set(id,(counts.get(id) || 0)+1);
        }
        const key=JSON.stringify([this.selectedProject,items.length,maxHeightCss,
            projects.map(p=>[p.id,p.title,p.color,counts.get(p.id)])]);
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
                this.sidebar.hide();
                this.inspectedTaskId=this.linking=null;
                this.pageSize = 80;
                if (id !== 'ALL') this.composeProjectId = id;
                this._syncComposerChrome();
                this.callbacks.onSelectProject?.(id);
            });
            this.sidebarList.add_actor(btn);
        };

        makeItem('ALL', 'All projects', items.length, null);
        const sep = new St.Widget({style_class: 'lp-cal-divider'});
        this.sidebarList.add_actor(sep);
        for (const p of projects) {
            makeItem(p.id, p.title, counts.get(p.id) || 0, p.color);
        }
    }

    // Build the viewport first. Fill the rest of a long page in short idle
    // slices, stopping when hidden. A new filter discards any unfinished work.
    _queueRows() {
        if (this.rowTimer || !this.pendingRows.length || !this.actor.is_mapped()) return;
        this.rowTimer=GLib.timeout_add(GLib.PRIORITY_DEFAULT_IDLE,16,()=>{
            this.rowTimer=0;
            if (!this.actor.is_mapped()) return GLib.SOURCE_REMOVE;
            const until=GLib.get_monotonic_time()+4000;
            while (this.pendingRows.length && GLib.get_monotonic_time()<until)
                this.pendingRows.shift()();
            this._queueRows();
            return GLib.SOURCE_REMOVE;
        });
    }

    _buildTaskRow(task, pMap, subs, today, apiConnected, isDemo, theme) {
        const proj = pMap[task.projectId] || pMap.INBOX_PROJECT;
        const tracking = this.currentTaskId && this.currentTaskId === task.id;
        const row = new St.BoxLayout({
            style_class: 'lp-task-row' + (task.isDone ? ' lp-task-row-done' : '') + (tracking || task.id===this.inspectedTaskId ? ' lp-task-tracking' : ''),
            x_expand: true
        });

        const check=UI.checkbox(task.isDone, (task.isDone?'Reopen ':'Complete ')+task.title,
            theme, ()=>{
                UI.feedback(check,this.lastOpts.animations);
                this.callbacks.onToggleTask?.(task);
            });
        row.add_actor(check);

        const related=this.linkedHabits?.get(task.id);
        if (related?.length) {
            const h=related[0];
            const badge=new St.Button({style_class:'lp-button lp-source-button',can_focus:true,
                accessible_name:'Open habit · '+h.title,y_align:St.Align.MIDDLE});
            badge.set_child(UI.dot(h.tint));
            UI.tooltip(badge,'Open habit · '+h.title,this.callbacks.onHover);
            badge.connect('clicked',()=>this.callbacks.onHabit?.(h.id,task.doneDay || this.day));
            row.add_actor(badge);
        }

        // Task title + subtle badges
        const mid = new St.BoxLayout({vertical: true, x_expand: true, style_class: 'lp-task-mid', y_align: Clutter.ActorAlign.CENTER});
        const detailsBtn = UI.title(task.title,task.isDone,()=>{
            this.linking=null;
            this.inspectedTaskId = !this.lastOpts.collapsed && this.inspectedTaskId === task.id ? null : task.id;
            if (this.inspectedTaskId && this.lastOpts.collapsed) {
                this.callbacks.onExpand?.();
                this.lastOpts={...this.lastOpts,collapsed:false};
            }
            this._refreshList();
            this.listButtons.get(task.id)?.grab_key_focus();
        });
        detailsBtn.connect('key-press-event', (_actor,event) => {
            if (event.get_key_symbol() !== Clutter.KEY_Escape || !this.inspectedTaskId) return Clutter.EVENT_PROPAGATE;
            this.closeDetail();
            return Clutter.EVENT_STOP;
        });
        UI.tooltip(detailsBtn,task.title+' · Open details',this.callbacks.onHover);
        row.titleButton=detailsBtn;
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
            const trkBtn = UI.timer(tracking,()=>this.callbacks.onToggleTrack?.(task, tracking));
            UI.tooltip(trkBtn,tracking?'Stop timer':'Start timer',this.callbacks.onHover);
            meta.add_actor(trkBtn);
        }
        row.add_actor(meta);
        return row;
    }

    closeDetail() {
        if (this.sidebar.visible) {
            this.sidebar.hide();
            this._refreshList();
            this.projectButton.grab_key_focus();
            return true;
        }
        if (!this.inspectedTaskId) return false;
        const id=this.inspectedTaskId;
        if (this.linking===id) this.linking=null;
        else this.inspectedTaskId=null;
        this._refreshList();
        this.listButtons.get(id)?.grab_key_focus();
        return true;
    }

    _taskDetails(detail,task,pMap,isDemo) {
        const project=pMap[task.projectId] || pMap.INBOX_PROJECT;
        const head=UI.add(detail,new St.BoxLayout({style_class:'lp-section-head'}));
        const title=UI.add(head,UI.label(task.title,'lp-heading lp-cal-day-title'),true);
        title.clutter_text.line_wrap=true;
        title.clutter_text.line_wrap_mode=Pango.WrapMode.WORD_CHAR;
        title.clutter_text.ellipsize=Pango.EllipsizeMode.NONE;
        UI.add(head,UI.control('×','Close details',()=>{this.sidebar.hide();this.linking=null;this.closeDetail();},'lp-button lp-task-track-btn'));
        const facts=UI.add(detail,new St.BoxLayout({vertical:true,style_class:'lp-facts'}));
        UI.fact(facts,project.title,task.isDone?'Completed':'Open',null,project.color);
        if (task.doneDay) UI.fact(facts,'Completed',UI.dayLabel(task.doneDay));
        if (task.dueDay) UI.fact(facts,'Due',UI.dayLabel(task.dueDay));
        if (task.timeSpent) UI.fact(facts,'Recorded',formatDurationMs(task.timeSpent));
        if (task.timeEstimate) UI.fact(facts,'Estimate',formatDurationMs(task.timeEstimate));
        const controls=UI.add(detail,new St.BoxLayout({style_class:'lp-task-meta'}));
        UI.add(controls,UI.control(task.isDone?'Reopen':'Complete','Change task status',
            ()=>this.callbacks.onToggleTask?.(task)));
        if (!task.isDone && (this.apiConnected || isDemo)) {
            const tracking=task.id===this.currentTaskId;
            UI.add(controls,UI.timer(tracking,()=>this.callbacks.onToggleTrack?.(task,tracking)));
        }
        if (!task.isDone && !task.id.startsWith('pending:') && this.callbacks.onPlanner) {
            const plan = UI.add(detail,new St.BoxLayout({style_class:'lp-task-meta'}));
            for (const page of ['Plan','Focus']) UI.add(plan,UI.control(page,page+' on '+task.title,
                ()=>this.callbacks.onPlanner(page.toLowerCase(),'task',task.id)));
        }
        const links = new St.BoxLayout({style_class:'lp-task-meta'});
        const day = task.doneDay || task.dueDay;
        if (day) links.add_actor(UI.control('Calendar','View '+day,()=>this.callbacks.onCalendar?.(day)));
        const habits = (this.lastOpts.habits || []).filter(h=>!h.auto);
        if (!isDemo && !task.id.startsWith('pending:') && habits.length) {
            const open = this.linking===task.id;
            links.add_actor(UI.control(open?'Close':'Link habit','Manage linked habits',()=>{
                this.linking=open?null:task.id;
                this._refreshList();
            }));
            detail.add_actor(links);
            if (open) for (const h of habits) {
                const linked = Object.hasOwn(h.tasks || {},task.id);
                const timed = h.type==='StopWatch' || (h.type==='RepeatedCountdownReminder' && h.streakMinValue>=60000);
                const unit = timed?'recorded time':'one check-in on completion';
                const name=(linked?'Unlink ':'Link ')+h.title+' · '+unit;
                detail.add_actor(UI.detailAction(name,name,
                    ()=>this.callbacks.onLink?.(linked?'unlink':'link',h.id,task.id)));
            }
            for (const h of this.linkedHabits.get(task.id) || []) {
                UI.fact(detail,h.title,'Open habit',()=>this.callbacks.onHabit?.(h.id,task.doneDay || this.day),h.tint);
            }
        } else if (day) detail.add_actor(links);
        for (const event of this.lastOpts.events || []) {
            if (event.taskId===task.id) UI.fact(detail,event.title,'Open event',
                ()=>this.callbacks.onWorkspace?.('event',event.startDate,event),event.calColor);
        }
    }

    update(opts) {
        if (this.lastOpts && (this.lastOpts.selectedDate!==opts.selectedDate ||
            this.lastOpts.mode!==opts.mode || this.lastOpts.tasksData.mode!==opts.tasksData.mode)) {
            this.linking=this.inspectedTaskId=null;
        }
        if (opts.inspect) {
            this.inspectedTaskId=opts.inspect;
            this.linking=null;
            this.sidebar.hide();
        }
        this.lastOpts=opts.inspect?{...opts,inspect:null}:opts;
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
        const day = this.day = opts.selectedDate || today;
        this.currentTaskId = data.currentTaskId || '';
        this.apiConnected = Boolean(data.apiConnected);
        const isDemo = data.mode === 'demo';
        this._syncComposerChrome();

        const ui = uiScale || 1;
        const wide=width>=815*ui;
        const stacked=!wide;
        this.mainRow.vertical=stacked;
        const showDetails=!opts.collapsed;
        const sideW=UI.sidebarWidth(width,ui);
        const paneW=wide && showDetails?width-sideW-12*ui:width;
        this.compact=paneW<645*ui;
        this.mode=mode;
        const bodyCss=Math.max(120,Math.floor(height/ui));
        const sideCss=Math.min(155,Math.floor(bodyCss*0.32));
        const chrome=(this.search.visible?148:106)+(this.sidebar.visible?sideCss+16:0);
        const listCss=Math.max(108,bodyCss-chrome);
        this.sidebar.set_width(paneW);
        this.pane.set_width(paneW);
        if (listCss!==this.listHeight) {
            this.listHeight=listCss;
            this.listScroll.set_style('max-height:'+listCss+'px;');
        }
        this.details.visible=wide && showDetails;
        this.details.set_width(sideW);
        if (bodyCss!==this.bodyHeight) {
            this.bodyHeight=bodyCss;
            this.detailsScroll.set_style('max-height:'+Math.max(130,bodyCss-28)+'px;');
        }
        const pMap=projectMap(this.projects);
        const subs=subtaskCounts(data.items || []);
        const scope=filterTasks(data.items || [],mode,'ALL',today,day).filter(t=>
            !this.query || (t.title+' '+(pMap[t.projectId]?.title || '')).toLocaleLowerCase().includes(this.query));
        const filtered=this.selectedProject==='ALL'?scope:scope.filter(t=>(t.projectId || 'INBOX_PROJECT')===this.selectedProject);
        const shown=filtered.slice(0,this.pageSize);
        const overdueGroupsToShow=mode==='today' && day===today
            ? overdueGroups(shown.filter(t=>t.dueDay<today)) : [];
        const collapsedIds=new Set();
        for (const group of overdueGroupsToShow) {
            group.expanded=this.expandedGroups.has(group.key) || group.tasks.some(t=>t.id===this.currentTaskId);
            if (!group.expanded && group.tasks.length>1)
                for (const t of group.tasks) collapsedIds.add(t.id);
        }
        const project=pMap[this.selectedProject];
        if (this.sidebar.visible) this._buildSidebar(this.projects,scope,sideCss);
        this.projectButton.get_child().set_text(this.sidebar.visible?'Close projects':'Projects');
        const scopeTitle=project?.title || 'All projects';
        const overdue=mode==='today' && day===today?filtered.filter(t=>t.dueDay<today).length:0;
        this.viewLabel.set_text(scopeTitle+' · '+filtered.length+(filtered.length===1?' task':' tasks')+
            (overdue?' · '+overdue+' overdue':''));
        this.linkedHabits=new Map();
        for (const h of opts.habits || []) for (const id of Object.keys(h.tasks || {})) {
            if (!this.linkedHabits.has(id)) this.linkedHabits.set(id,[]);
            this.linkedHabits.get(id).push(h);
        }
        // Explicit links resolve by ID even outside the current project, page or Done limit.
        const selected=this.inspectedTaskId && (data.items.find(t=>t.id===this.inspectedTaskId) ||
            Object.values(data.history || {}).flat().find(t=>t.id===this.inspectedTaskId));
        if (!selected) this.inspectedTaskId=this.linking=null;
        const detailKey=JSON.stringify([selected,pMap[selected?.projectId],this.linking,day,opts.habits?.map(h=>[h.id,h.title,h.auto,h.tasks,h.tint,h.type,h.streakMinValue]),
            opts.events,opts.summary,showDetails,wide,theme?.id,this.currentTaskId,this.apiConnected,isDemo]);
        const renderDetails=panel=>{
            if (selected) this._taskDetails(panel,selected,pMap,isDemo);
            else UI.daySummary(panel,opts.summary,this.callbacks.onWorkspace);
        };
        if (detailKey!==this.detailKey) {
            this.detailKey=detailKey;
            this.detailsList.destroy_all_children();
            if (wide && showDetails) renderDetails(this.detailsList);
            if (this.detailsScroll.vscroll?.adjustment && (opts.inspect || this.lastDetail!==this.inspectedTaskId))
                this.detailsScroll.vscroll.adjustment.value=0;
            this.lastDetail=this.inspectedTaskId;
        }
        const rowKeys=new Map(shown.filter(t=>!collapsedIds.has(t.id)).map(t=>{
            const h=this.linkedHabits.get(t.id)?.[0], p=pMap[t.projectId] || pMap.INBOX_PROJECT;
            return [t.id,JSON.stringify([t.title,t.isDone,t.doneDay,t.dueDay,t.timeSpent,t.pending,subs[t.id],
                p.id,p.title,p.color,this.projects.length>1,h?.id,h?.title,h?.tint,
                t.id===this.currentTaskId,t.id===this.inspectedTaskId,this.compact,mode,
                today,theme?.id,this.apiConnected,isDemo])];
        }));
        const listKey = JSON.stringify([mode,today,day,stacked && showDetails ? detailKey : null,
            this.selectedProject,this.query,this.pageSize,filtered.length,
            overdueGroupsToShow.map(g=>[g.key,g.tasks[0].title,g.tasks.length,g.expanded]),[...rowKeys]]);
        if (listKey !== this.listKey) {
            this.listKey = listKey;
            this.pendingRows=[];
            this.listButtons.clear();
            const viewport=Math.ceil(listCss/38)+2;
            const removed=this.taskList.get_children().filter(child=>!child.rowKey ||
                rowKeys.get(child.taskId)!==child.rowKey);
            // Batch large filter/mode changes while unmapped. Small edits keep
            // their existing rows and keyboard focus in the mapped list.
            const batch=removed.length>4 || rowKeys.size-this.rows.size>4;
            if (batch) this.taskList.hide();
            // Keep unchanged rows mounted when only the selection, a single
            // task, the inspector or the page boundary changed.
            for (const child of removed) {
                if (child.rowKey) this.rows.delete(child.taskId);
                child.destroy();
            }
            let index=0, built=0;
            const append=actor=>{
                if (!actor.get_parent()) this.taskList.insert_child_at_index(actor,index);
                else if (this.taskList.get_child_at_index(index)!==actor)
                    this.taskList.set_child_at_index(actor,index);
                index++;
            };
            const enqueue=build=>{
                if (this.pendingRows.length || built>=viewport) this.pendingRows.push(build);
                else build();
            };
            const addTask=t=>enqueue(()=>{
                let actor=this.rows.get(t.id);
                if (!actor) {
                    actor=this._buildTaskRow(t,pMap,subs,today,this.apiConnected,isDemo,theme);
                    actor.taskId=t.id;
                    actor.rowKey=rowKeys.get(t.id);
                    this.rows.set(t.id,actor);
                    built++;
                }
                this.listButtons.set(t.id,actor.titleButton);
                append(actor);
            });
            if (stacked && showDetails && selected) {
                const panel=UI.inspector();
                append(panel);
                panel.set_style('spacing:8px;');
                renderDetails(panel);
                if (this.listScroll.vscroll?.adjustment) this.listScroll.vscroll.adjustment.value=0;
            }
            const addHeading = text => enqueue(()=>append(new St.Label({text, style_class:'lp-heading lp-list-section'})));
            if (!shown.length) {
                const msg = this.query ? 'No tasks match your search.'
                    : day!==today ? 'No matching tasks on this date.'
                    : mode === 'today' ? 'Nothing due today. Add a task or browse Open.'
                    : mode === 'done' ? 'No completed tasks in this project.' : 'No open tasks in this project.';
                append(new St.Label({text:msg, style_class:'lp-muted lp-cal-empty-msg'}));
            } else if (day!==today) {
                for (const completed of [false,true]) {
                    const matches=shown.filter(t=>Boolean(t.isDone)===completed);
                    if (matches.length) {
                        addHeading(completed?'Completed on this date':'Due on this date');
                        matches.forEach(addTask);
                    }
                }
            } else if (mode === 'today') {
                const due = shown.filter(task => task.dueDay === today);
                if (due.length) {
                    addHeading('Due today');
                    due.forEach(addTask);
                }
                if (overdueGroupsToShow.length) {
                    addHeading('Overdue');
                    for (const {key,tasks,expanded} of overdueGroupsToShow) {
                        if (tasks.length === 1) { addTask(tasks[0]); continue; }
                        enqueue(()=>{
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
                            append(group);
                        });
                        if (expanded) tasks.forEach(addTask);
                    }
                }
            } else shown.forEach(addTask);
            if (filtered.length > shown.length) enqueue(()=>{
                const more = new St.Button({label:`Show more · ${filtered.length - shown.length} remaining`,
                    style_class:'lp-button lp-task-group',can_focus:true,x_fill:true});
                more.get_child().x_align = Clutter.ActorAlign.START;
                more.connect('clicked', () => {
                    const firstNew = filtered[this.pageSize]?.id;
                    this.pageSize += 80;
                    this._refreshList();
                    this.listButtons.get(firstNew)?.grab_key_focus();
                });
                append(more);
            });
            if (stacked && showDetails && !selected) enqueue(()=>{
                const panel=UI.inspector();
                append(panel);
                renderDetails(panel);
            });
            if (batch) this.taskList.show();
        }
        this._queueRows();

        let status = '';
        if (isDemo) status = '';
        else if (data.attention?.length) {
            const ids = data.attention.map(op => '#' + op.seq).join(', ');
            status = `Needs attention · ${ids} · ${data.attention[0].error}`;
        } else if (data.retryingOps) status = `Retrying · ${data.retryingOps} waiting for Super Productivity`;
        else if (data.apiConnected) status = data.pendingOps ? `Pending · ${data.pendingOps} change(s)` : '';
        else if (data.apiError) status = data.apiError + (data.pendingOps ? ` · ${data.pendingOps} queued offline` : '');
        else if (data.pendingOps) status = `Offline queue · ${data.pendingOps} pending change${data.pendingOps === 1 ? '' : 's'} for Super Productivity`;
        else if (data.apiConfigured) status = 'Offline backup view · open Super Productivity for live sync';
        else status = 'Cached tasks · Enable the Super Productivity API to sync changes.';
        this.statusText.set_text(status);
        this.footer.visible = Boolean(status);
    }

    dispose() {
        if (this.searchTimer) GLib.source_remove(this.searchTimer);
        if (this.rowTimer) GLib.source_remove(this.rowTimer);
        this.pendingRows=[];
        this.rows.clear();
        this.addBtn = null;
        this.listButtons.clear();
    }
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
