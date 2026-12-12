'use strict';

const {Clutter, Gtk, St} = imports.gi;

function findCommands(commands, query) {
    const words = query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
    return commands.filter(command => {
        const text = `${command.label} ${command.keywords || ''}`.toLocaleLowerCase();
        return words.every(word => text.includes(word));
    }).slice(0, 9);
}

class CommandPalette {
    constructor(close) {
        this.close = close;
        this.commands = [];
        this.results = [];
        this.selected = 0;
        this.actor = new St.BoxLayout({vertical:true, style_class:'lp-day-popup lp-command-palette',
            visible:false, reactive:true});
        this.input = new St.Entry({hint_text:'Search commands…', accessible_name:'Search Lifeprint commands',
            style_class:'lp-task-entry lp-command-input', can_focus:true});
        this.input.clutter_text.set_single_line_mode(true);
        this.list = new St.BoxLayout({vertical:true, style_class:'lp-command-results'});
        this.scroll = new St.ScrollView({hscrollbar_policy:Gtk.PolicyType.NEVER,
            vscrollbar_policy:Gtk.PolicyType.AUTOMATIC, overlay_scrollbars:true});
        this.scroll.add_actor(this.list);
        this.actor.add_actor(this.input);
        this.actor.add_actor(this.scroll);
        this.input.clutter_text.connect('text-changed', () => this._update());
        this.input.clutter_text.connect('activate', () => this.activate(this.selected));
        const handleKeys = (_actor, event) => {
            const key = event.get_key_symbol();
            if (key === Clutter.KEY_Escape) {
                this.close();
                return Clutter.EVENT_STOP;
            }
            if (key === Clutter.KEY_Down || key === Clutter.KEY_Up) {
                if (this.results.length) {
                    const delta = key === Clutter.KEY_Down ? 1 : -1;
                    this.selected = (this.selected + delta + this.results.length) % this.results.length;
                    this._highlight();
                }
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        };
        this.input.clutter_text.connect('key-press-event', handleKeys);
        this.actor.connect('key-press-event', handleKeys);
    }

    open(commands) {
        this.commands = commands;
        this.input.set_text('');
        this._update();
        this.actor.show();
        return this.input.clutter_text;
    }

    _update() {
        this.results = findCommands(this.commands, this.input.get_text());
        this.selected = 0;
        const adjustment = this.scroll.vscroll.adjustment;
        adjustment.value = 0;
        this.list.destroy_all_children();
        if (!this.results.length) {
            this.list.add_actor(new St.Label({text:'No matching commands', style_class:'lp-muted lp-command-empty'}));
            return;
        }
        for (const [index, command] of this.results.entries()) {
            const button = new St.Button({label:command.label, accessible_name:command.label,
                style_class:'lp-button lp-command-result', can_focus:true, x_expand:true, x_fill:true});
            button.get_child().x_align = Clutter.ActorAlign.START;
            button.connect('clicked', () => this.activate(index));
            this.list.add_actor(button);
        }
        this._highlight();
    }

    _highlight() {
        this.list.get_children().forEach((row, index) => {
            if (index === this.selected) row.add_style_class_name('lp-active');
            else row.remove_style_class_name('lp-active');
        });
        const row = this.list.get_child_at_index(this.selected);
        if (row && row.has_allocation()) {
            const box = row.get_allocation_box();
            const adj = this.scroll.vscroll.adjustment;
            if (box.y1 < adj.value) adj.value = box.y1;
            else if (box.y2 > adj.value + adj.page_size) adj.value = box.y2 - adj.page_size;
        }
    }

    activate(index) {
        const command = this.results[index];
        if (!command) return;
        this.close();
        command.run();
    }
}

module.exports = {CommandPalette, findCommands};
