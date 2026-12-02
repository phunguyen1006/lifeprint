'use strict';

const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const Cal = require('./calendar');

class Heatmap {
    constructor(onHover, onSelect) {
        this.actor = new St.Widget({layout_manager:new Clutter.BinLayout(),reactive:true,track_hover:true,
            clip_to_allocation:true,can_focus:true});
        this.canvas = new St.DrawingArea({x_expand:true,y_expand:true});
        this.actor.add_child(this.canvas);
        const marks = new St.Widget({layout_manager:new Clutter.FixedLayout(),x_expand:true,y_expand:true});
        this.actor.add_child(marks);
        this.hoverMark = new St.Widget({style_class:'lp-day-hover',visible:false});
        this.pinMark = new St.Widget({style_class:'lp-day-pin',visible:false});
        marks.add_child(this.hoverMark);
        marks.add_child(this.pinMark);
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
        this.ids = [];
    }
}
module.exports = {Heatmap};
