'use strict';

// Synthetic rendering data lives only in the desklet process.
function example(year, today, weekDates=[]) {
    const sources = {}, dayMs = 86400000;
    const start = Date.UTC(year, 0, 1), end = Math.min(Date.UTC(year + 1, 0, 1) - dayMs, Date.parse(today));
    const core = ['chess','anki','github','journal','readest','super_productivity'];
    [...core,'activitywatch','local_git','combined'].forEach((src, index) => {
        const days = {};
        let current = 0, longest = 0, total = 0, active = 0, best = null, lastRun = 0, week = 0, month = 0;
        const scale = [2,19,3,112,12,15,65,1][index];
        const endDate = new Date(end);
        const weekStart = end - ((endDate.getUTCDay() + 6) % 7) * dayMs;
        for (let t = start, i = 0; t <= end; t += dayMs, i++) {
            const day = new Date(t).toISOString().slice(0,10);
            const value = src === 'combined' ? core.filter(s => sources[s].days[day]).length :
                ((i * (17 + index) + Math.floor(i / 9) * 5) % 13 > 4 ? (1 + (i * 3 + index) % 7) * scale : 0);
            lastRun = current;
            current = value ? current + 1 : 0;
            longest = Math.max(longest, current);
            if (value) {
                days[day] = value;
                total += value;
                active++;
                if (!best || value > days[best]) best = day;
                if (t >= weekStart) week += value;
                if (new Date(t).getUTCMonth() === endDate.getUTCMonth()) month += value;
            }
        }
        sources[src] = {days, status:'demo', years:{[year]:{total, active, best, longest, week, month,
            current: current || (endDate.toISOString().startsWith(today) ? lastRun : 0),
            average:active ? Math.round(total / active * 10) / 10 : 0,
            cuts:src === 'combined' ? [1,2,3] : src === 'journal' ? [99,299,699] :
                src === 'activitywatch' ? [120,240,360] : [2 * scale, 4 * scale, 6 * scale]}}};
        if (src === 'anki') {
            sources[src].study_minutes = Object.fromEntries(
                Object.entries(days).map(([day, reviews]) => [day, Math.floor(reviews / 4)]));
        }
        if (src === 'super_productivity') {
            sources[src].task_counts = Object.fromEntries(
                Object.entries(days).map(([day, minutes]) => [day, Math.ceil(minutes / 30)]));
        }
    });
    // A Monday–Sunday comparison can include dates on either side of New Year.
    const adjacent = weekDates.filter(day => day <= today && Number(day.slice(0,4)) !== year);
    for (const y of new Set(adjacent.map(day => Number(day.slice(0,4))))) {
        const other = example(y,today);
        for (const [src,data] of Object.entries(sources)) {
            data.years[y] = other[src].years[y];
            for (const field of ['days','study_minutes','task_counts'])
                for (const day of adjacent)
                    if (Object.hasOwn(other[src][field] || {},day)) data[field][day] = other[src][field][day];
        }
    }
    sources.practice = {study4:{},metroielts:{}};
    for (const day of [...Object.keys(sources.combined.days), ...adjacent]) {
        const index = Math.floor(Date.parse(day)/dayMs);
        if (index%3===0) sources.practice.study4[day]=1;
        if (index%4===0) sources.practice.metroielts[day]=2;
    }
    return sources;
}

function exampleSchedule(today) {
    const dayMs = 86400000;
    const shift = (n) => new Date(Date.parse(today + 'T00:00:00Z') + n * dayMs).toISOString().slice(0, 10);
    const calendars = [
        {id: 'demo:study', name: 'Study', color: '#52798C', backend: 'caldav', account: 'demo@example.com', enabled: true, count: 4},
        {id: 'demo:working', name: 'Working', color: '#FD7941', backend: 'caldav', account: 'demo@example.com', enabled: true, count: 4},
        {id: 'demo:todoist', name: 'Todoist', color: '#D94436', backend: 'caldav', account: 'demo@example.com', enabled: true, count: 3},
        {id: 'demo:reading', name: 'Reading', color: '#E9E3D8', backend: 'caldav', account: 'demo@example.com', enabled: true, count: 2}
    ];
    const d0 = today, d1 = shift(1), d2 = shift(2), d3 = shift(3), dm1 = shift(-1), dm2 = shift(-2), d5 = shift(5);
    const events = [
        {
            id: 'ds1', cal: 'demo:study', title: 'Algorithm practice & Anki review',
            startDate: d0, endDate: d0, startTime: '08:30', endTime: '10:00', allDay: false,
            loc: 'Desk', url: 'https://docs.google.com/document/d/demo-notes',
            desc: 'Review dynamic programming notes and complete 2 graph problems.\n• Practice sheet attached below',
            recurrence: 'Every weekday',
            links: [
                {url: 'https://docs.google.com/document/d/demo-notes', label: 'Open Google Doc', kind: 'link'},
                {url: 'https://github.com/phunguyen1006/lifeprint', label: 'Open on GitHub', kind: 'link'}
            ]
        },
        {
            id: 'dw1', cal: 'demo:working', title: 'Deep work sprint',
            startDate: d0, endDate: d0, startTime: '14:00', endTime: '16:30', allDay: false,
            loc: '', url: '',
            desc: 'Focus block: finish sprint milestones with notifications silenced.'
        },
        {
            id: 'dt1', cal: 'demo:todoist', title: 'Weekly planning checklist',
            startDate: d0, endDate: d0, startTime: '', endTime: '', allDay: true,
            loc: '', url: 'https://app.todoist.com/app/task/demo-1',
            desc: 'Open task in Todoist to check off weekly priorities.',
            links: [{url: 'https://app.todoist.com/app/task/demo-1', label: 'Open in Todoist', kind: 'link'}]
        },
        {
            id: 'dr1', cal: 'demo:reading', title: 'Evening reading chapter 5',
            startDate: d0, endDate: d0, startTime: '21:00', endTime: '22:00', allDay: false,
            loc: '', url: ''
        },
        {
            id: 'ds2', cal: 'demo:study', title: 'Systems design notes',
            startDate: d1, endDate: d1, startTime: '09:30', endTime: '11:00', allDay: false,
            loc: 'Library', url: ''
        },
        {
            id: 'dw2', cal: 'demo:working', title: 'Product sync',
            startDate: d1, endDate: d1, startTime: '15:00', endTime: '16:00', allDay: false,
            loc: 'Google Meet', url: 'https://meet.google.com/abc-defg-hij',
            desc: 'Weekly roadmap review and demo walkthrough.',
            recurrence: 'Weekly',
            organizer: {name: 'Alex Chen', email: 'alex@example.com'},
            attendees: [
                {name: 'Alex Chen', email: 'alex@example.com', status: 'accepted'},
                {name: 'Phu Nguyen', email: 'demo@example.com', status: 'accepted'},
                {name: 'Sam Patel', email: 'sam@example.com', status: 'needs-action'}
            ],
            links: [
                {url: 'https://meet.google.com/abc-defg-hij', label: 'Join with Google Meet', kind: 'conference'},
                {url: 'https://docs.google.com/presentation/d/demo-deck', label: 'Open Google Slides', kind: 'attachment'}
            ]
        },
        {id: 'dt2', cal: 'demo:todoist', title: 'Submit project report', startDate: d2, endDate: d2, startTime: '17:00', endTime: '17:30', allDay: false, loc: '', url: ''},
        {id: 'ds3', cal: 'demo:study', title: 'English speaking session', startDate: d2, endDate: d2, startTime: '19:30', endTime: '21:00', allDay: false, loc: '', url: ''},
        {id: 'dw3', cal: 'demo:working', title: 'Code review block', startDate: d3, endDate: d3, startTime: '10:00', endTime: '12:00', allDay: false, loc: '', url: ''},
        {id: 'dr2', cal: 'demo:reading', title: 'Research paper digest', startDate: d5, endDate: d5, startTime: '20:00', endTime: '21:15', allDay: false, loc: '', url: ''},
        {id: 'ds0', cal: 'demo:study', title: 'Mock review session', startDate: dm1, endDate: dm1, startTime: '18:00', endTime: '19:30', allDay: false, loc: '', url: ''},
        {id: 'dw0', cal: 'demo:working', title: 'Sprint kickoff', startDate: dm2, endDate: dm2, startTime: '10:00', endTime: '11:30', allDay: false, loc: '', url: ''},
        {id: 'dt0', cal: 'demo:todoist', title: 'Renew monthly goals', startDate: dm1, endDate: dm1, startTime: '', endTime: '', allDay: true, loc: '', url: ''}
    ];
    return {
        enabled: true,
        sync: {status: 'demo', last_sync_completed: null, last_error: '', note: 'Demo schedule'},
        calendars,
        events
    };
}

function exampleTasks(today) {
    const projects = [
        {id: 'INBOX_PROJECT', title: 'Inbox', color: '#90BBA5', openCount: 2, totalCount: 3},
        {id: 'demo:study', title: 'Chinese', color: '#EC407A', openCount: 3, totalCount: 4},
        {id: 'demo:chess', title: '2000 Elo Chess', color: '#66BB6A', openCount: 2, totalCount: 2}
    ];
    const items = [
        {id: 'dt_1', title: 'Review HSK5 vocabulary deck', projectId: 'demo:study', parentId: '', dueDay: today, isDone: false, doneOn: null, timeSpent: 900000, timeEstimate: 1800000, pending: false},
        {id: 'dt_2', title: 'Read 15 pages graded reader', projectId: 'demo:study', parentId: '', dueDay: today, isDone: false, doneOn: null, timeSpent: 0, timeEstimate: 1200000, pending: false},
        {id: 'dt_3', title: 'Analyze endgame mistakes (rook vs pawn)', projectId: 'demo:chess', parentId: '', dueDay: today, isDone: false, doneOn: null, timeSpent: 600000, timeEstimate: 1500000, pending: false},
        {id: 'dt_4', title: '20 tactical puzzles', projectId: 'demo:chess', parentId: '', dueDay: '', isDone: false, doneOn: null, timeSpent: 0, timeEstimate: 900000, pending: false},
        {id: 'dt_5', title: 'Clean desk & organize notes', projectId: 'INBOX_PROJECT', parentId: '', dueDay: today, isDone: false, doneOn: null, timeSpent: 0, timeEstimate: 600000, pending: false},
        {id: 'dt_6', title: 'Reply mentor feedback', projectId: 'INBOX_PROJECT', parentId: '', dueDay: '', isDone: false, doneOn: null, timeSpent: 0, timeEstimate: 0, pending: false},
        {id: 'dt_7', title: 'Shadowing practice audio track 12', projectId: 'demo:study', parentId: '', dueDay: today, isDone: true, doneDay: today, doneOn: Date.now(), timeSpent: 1200000, timeEstimate: 1200000, pending: false},
        {id: 'dt_8', title: 'Setup weekly review checklist', projectId: 'INBOX_PROJECT', parentId: '', dueDay: today, isDone: true, doneDay: today, doneOn: Date.now(), timeSpent: 300000, timeEstimate: 300000, pending: false}
    ];
    return {
        apiConfigured: false,
        apiConnected: false,
        apiError: '',
        mode: 'demo',
        pendingOps: 0,
        currentTaskId: 'dt_1',
        projects,
        items
    };
}

function exampleHabits(today = '2024-11-26') {
    const shift = n => {
        const [y, m, d] = today.split('-').map(Number);
        const dt = new Date(Date.UTC(y, m - 1, d + n));
        return dt.toISOString().slice(0, 10);
    };
    const mkDays = offsets => Object.fromEntries(offsets.map(o => [shift(o), 1]));
    return {
        mode: 'demo',
        summary: {enabledCount: 2, completedTodayCount: 1},
        items: [
            {
                id: 'dh_read', title: 'Reading', type: 'ClickCounter', isOn: false,
                isTrackStreaks: true, streakMinValue: 1, todayValue: 1,
                currentStreak: 5, longestStreak: 5, totalDays: 14,
                days: mkDays([0, -1, -2, -3, -4, -6, -7, -9, -10, -12, -14, -15, -18, -21])
            },
            {
                id: 'dh_stretch', title: 'Stretching', type: 'ClickCounter', isOn: false,
                isTrackStreaks: true, streakMinValue: 1, todayValue: 0,
                currentStreak: 3, longestStreak: 3, totalDays: 9,
                days: mkDays([-1, -2, -3, -5, -8, -9, -11, -15, -20])
            }
        ]
    };
}

module.exports = {example, exampleSchedule, exampleTasks, exampleHabits};
