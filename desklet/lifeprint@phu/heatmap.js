'use strict';

const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const Cal = require('./calendar');
const spokenDate = new Intl.DateTimeFormat('en-US',{dateStyle:'full',timeZone:'UTC'});

function keyboardDay(grid, current, today, key) {
    const index = date => Math.round((Date.parse(date + 'T00:00:00Z') - grid.start) / 86400000);
    const clamp = value => Math.min(grid.length - 1, Math.max(0, value));
    const selected = current ? index(current) : index(today);
    const year = grid.mode === 'year';
    const steps = {
        [Clutter.KEY_Left]: year ? -7 : -1, [Clutter.KEY_Right]: year ? 7 : 1,
        [Clutter.KEY_Up]: year ? -1 : -grid.columns, [Clutter.KEY_Down]: year ? 1 : grid.columns,
    };
    if (key === Clutter.KEY_Home) return Cal.iso(grid,clamp(index(today)));
    if (key === Clutter.KEY_End) return Cal.iso(grid,grid.length - 1);
    return steps[key] ? Cal.iso(grid,clamp(clamp(selected) + steps[key])) : null;
}


class Heatmap {
    constructor(onHover, onSelect, sourceLabel = 'Activity') {
        this.actor = new St.Widget({layout_manager:new Clutter.BinLayout(),reactive:true,track_hover:true,
            clip_to_allocation:true,can_focus:true,accessible_name:sourceLabel + ' heatmap'});
        this.canvas = new St.DrawingArea({x_expand:true,y_expand:true});
        this.actor.add_child(this.canvas);
        const marks = new St.Widget({layout_manager:new Clutter.FixedLayout(),x_expand:true,y_expand:true});
        this.actor.add_child(marks);
        this.hoverMark = new St.Widget({style_class:'lp-day-hover',visible:false});
        this.pinMark = new St.Widget({style_class:'lp-day-pin',visible:false});
        marks.add_child(this.hoverMark);
        marks.add_child(this.pinMark);
        this.keyMark = new St.Widget({style_class:'lp-day-key',visible:false});
        marks.add_child(this.keyMark);
        this.keyDay = null;
        const focusDate = day => {
            this.keyDay = day;
            this._place(this.keyMark,day);
            const count = this.view.days?.[day];
            const status = day > this.view.today ? 'future date'
                : this.view.values?.[day]?.text || (count === undefined ? 'no recorded activity' : String(count));
            this.actor.accessible_name = `${sourceLabel} · ${spokenDate.format(new Date(day + 'T00:00:00Z'))} · ${status}`;
        };
        this.view = null;
        this.key = '';
        this.selected = null;
        this.hover = null;
        this.paintId = this.canvas.connect('repaint', area => {
            if (!this.view) return;
            const cr = area.get_context();
            try {
                Cal.paint(cr, this.grid, this.cells, this.view);
            } finally {
                cr.$dispose();
            }
        });
        this.ids = [
            this.actor.connect('key-focus-in', () => {
                if (this.grid && this.view) focusDate(this.selected || this.keyDay || keyboardDay(this.grid, null, this.view.today, Clutter.KEY_Home));
            }),
            this.actor.connect('key-focus-out', () => { this.keyMark.hide(); }),
            this.actor.connect('key-press-event', (_actor, event) => {
                if (!this.grid || !this.view) return Clutter.EVENT_PROPAGATE;
                const key = event.get_key_symbol();
                if ((key === Clutter.KEY_Return || key === Clutter.KEY_KP_Enter || key === Clutter.KEY_space) && this.keyDay) {
                    onSelect(this.keyDay);
                    return Clutter.EVENT_STOP;
                }
                const day = keyboardDay(this.grid,this.keyDay,this.view.today,key);
                if (!day) return Clutter.EVENT_PROPAGATE;
                focusDate(day);
                return Clutter.EVENT_STOP;
            }),
            this.actor.connect('motion-event', (actor, event) => {
                const [x, y] = event.get_coords();
                const day = this.dayAt(x, y);
                onHover(day, x, y, this.actor);
                return Clutter.EVENT_PROPAGATE;
            }),
            this.actor.connect('leave-event', () => {
                onHover(null);
                return Clutter.EVENT_PROPAGATE;
            }),
            this.actor.connect('button-press-event', (actor, event) => {
                if (event.get_button() !== 1) return Clutter.EVENT_PROPAGATE;
                return Clutter.EVENT_STOP;
            }),
            this.actor.connect('button-release-event', (actor, event) => {
                if (event.get_button() !== 1) return Clutter.EVENT_PROPAGATE;
                const [x,y] = event.get_coords();
                const day = this.dayAt(x,y);
                if (!day) return Clutter.EVENT_PROPAGATE;
                onSelect(day);
                return Clutter.EVENT_STOP;
            })
        ];
    }

    dayAt(stageX, stageY) {
        if (!this.grid) return null;
        const [ok,x,y] = this.actor.transform_stage_point(stageX, stageY);
        return ok ? Cal.hit(this.grid, x, y) : null;
    }

    _place(mark, day) {
        const box = Cal.dayBounds(this.grid,day);
        mark.visible = Boolean(box);
        if (!box) return;
        const [x,y,w,h] = box;
        mark.translation_x = Math.round(x);
        mark.translation_y = Math.round(y);
        mark.set_size(Math.max(1,Math.round(w)),Math.max(1,Math.round(h)));
        if (typeof mark.set_style === 'function' && this.grid?.cellRadius !== undefined) {
            const sharp = ['bw_pattern', 'brutalist', 'pixel', 'chamfer'].includes(this.cellShape);
            const r = sharp ? 0 : Math.max(0, Math.round(this.grid.cellRadius));
            mark.set_style('border-radius:' + r + 'px;');
        }
    }

    highlight(hover, selected) {
        if (hover !== this.hover) this._place(this.hoverMark,hover);
        if (selected !== this.selected) this._place(this.pinMark,selected);
        this.hover = hover;
        this.selected = selected;
    }

    update(view) {
        const nextShape = view.theme?.cellShape || 'rounded';
        const shapeChanged = nextShape !== this.cellShape;
        this.cellShape = nextShape;
        const maxH = Math.max(0, Math.floor(view.maxHeight || 0));
        const stretch = Boolean(view.stretch);
        const showAxes = view.showAxes !== false;
        const range = view.range;
        const layout = [range.mode,range.start,range.end,range.year,view.width,view.size,view.gap,view.scale,maxH,stretch,view.radius,showAxes].join('/');
        if (layout !== this.layoutKey) {
            this.layoutKey = layout;
            this.grid = Cal.rangeGeometry(range,view.width,view.size,view.gap,view.scale,maxH,stretch,view.radius,showAxes);
            this.cells = Cal.calendarCells(this.grid);
            this.actor.set_size(view.width, this.grid.height);
            this._place(this.hoverMark,this.hover);
            this._place(this.pinMark,this.selected);
            if (this.keyMark?.visible && !Cal.dayBounds(this.grid,this.keyDay)) {
                this.keyDay = keyboardDay(this.grid,null,view.today,Clutter.KEY_Home);
                this._place(this.keyMark,this.keyDay);
            } else if (this.keyMark?.visible) this._place(this.keyMark,this.keyDay);
        } else if (shapeChanged) {
            this._place(this.hoverMark,this.hover);
            this._place(this.pinMark,this.selected);
        }
        const themeId = view.theme?.id || (view.light ? 'light' : 'dark');
        const key = JSON.stringify([layout,themeId,view.light,view.accent,view.darkerLevels,view.cuts,view.cutsByYear,view.days,
            view.values,view.today,view.radius,view.fontSize]);
        if (key !== this.key) {
            this.key = key;
            this.view = view;
            this.canvas.queue_repaint();
        }
    }

    dispose() {
        this.canvas.disconnect(this.paintId);
        for (const id of this.ids) this.actor.disconnect(id);
        this.ids = [
            this.actor.connect('key-focus-in', () => {
                if (this.grid && this.view) focusDate(this.selected || this.keyDay || keyboardDay(this.grid, null, this.view.today, Clutter.KEY_Home));
            }),
            this.actor.connect('key-focus-out', () => { this.keyMark.hide(); }),
            this.actor.connect('key-press-event', (_actor, event) => {
                if (!this.grid || !this.view) return Clutter.EVENT_PROPAGATE;
                const key = event.get_key_symbol();
                if ((key === Clutter.KEY_Return || key === Clutter.KEY_KP_Enter || key === Clutter.KEY_space) && this.keyDay) {
                    onSelect(this.keyDay);
                    return Clutter.EVENT_STOP;
                }
                const day = keyboardDay(this.grid,this.keyDay,this.view.today,key);
                if (!day) return Clutter.EVENT_PROPAGATE;
                focusDate(day);
                return Clutter.EVENT_STOP;
            }),];
    }
}
module.exports = {Heatmap, keyboardDay};
