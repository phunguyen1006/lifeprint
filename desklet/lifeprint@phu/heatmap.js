'use strict';

const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const Cal = require('./calendar');

class Heatmap {
    constructor(onHover, onSelect) {
        this.actor = new St.DrawingArea({reactive:true, track_hover:true});
        this.view = null;
        this.key = '';
        this.selected = null;
        this.hover = null;
        this.ids = [
            this.actor.connect('repaint', area => {
                if (!this.view) return;
                const cr = area.get_context();
                try {
                    Cal.paint(cr, this.grid, this.cells, {...this.view, selected:this.selected, hover:this.hover});
                } finally {
                    cr.$dispose();
                }
            }),
            this.actor.connect('motion-event', (actor, event) => {
                const [x, y] = event.get_coords();
                const day = this.dayAt(x, y);
                if (this.hover !== day) {
                    this.hover = day;
                    this.actor.queue_repaint();
                }
                onHover(day, x, y, this.actor);
                return Clutter.EVENT_PROPAGATE;
            }),
            this.actor.connect('leave-event', () => {
                if (this.hover) {
                    this.hover = null;
                    this.actor.queue_repaint();
                }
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

    update(view, selected) {
        const maxH = Math.max(0, Math.floor(view.maxHeight || 0));
        const stretch = Boolean(view.stretch);
        const layout = [view.year,view.width,view.size,view.gap,view.scale,maxH,stretch ? 1 : 0].join('/');
        if (layout !== this.layoutKey) {
            this.layoutKey = layout;
            this.grid = Cal.geometry(view.year,view.width,view.size,view.gap,view.scale,maxH,stretch);
            this.cells = Cal.calendarCells(this.grid);
            this.actor.set_size(view.width, this.grid.height);
        }
        const key = JSON.stringify([layout,view.light,view.accent,view.darkerLevels,view.cuts,view.days,view.today,
            view.radius,view.fontSize,selected]);
        if (key !== this.key) {
            this.key = key;
            this.selected = selected;
            this.view = view;
            this.actor.queue_repaint();
        }
    }

    dispose() {
        for (const id of this.ids) this.actor.disconnect(id);
        this.ids = [];
    }
}
module.exports = {Heatmap};
