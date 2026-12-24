// The grid of icons, which scrolls sideways in pages or down row by row. Used for the main grid, the search results and the inside of a folder.
const Clutter = imports.gi.Clutter;
const St = imports.gi.St;
const {EllipsizeMode} = imports.gi.Pango;

const MINI_PER_ROW = 3;

// Sizes in real pixels, worked out from the size of the screen.
function metrics(width, height, columns, rows, iconScale, names) {
    const top = Math.round(Math.max(height * 0.105, 70 * global.ui_scale));
    const bottom = Math.round(Math.max(height * 0.07, 44 * global.ui_scale));
    const side = Math.round(width * 0.065);
    const cellW = Math.floor((width - side * 2) / columns);
    const cellH = Math.floor((height - top - bottom) / rows);
    const scale = global.ui_scale;
    const font = Math.max(10 * scale, Math.min(15 * scale, Math.round(Math.min(cellW * 0.098, cellH * 0.115))));
    const labelH = names ? Math.round(font * 1.7) : 0;
    const gap = names ? Math.round(cellH * 0.04) : 0;
    const room = Math.min(cellW * 0.8, cellH - labelH - gap);
    const icon = Math.round(Math.min(room, room * 0.82 * iconScale / 100) / 2) * 2;
    return {top, side, cellW, cellH, font, labelH, gap, icon, names};
}

class Tile {
    constructor(item, m, onPress) {
        this.item = item;
        this.m = m;
        this.hidden = false; // while its icon is being dragged
        this.actor = new St.Widget({reactive: true, width: m.cellW, height: m.cellH});
        this.actor.set_pivot_point(0.5, 0.5);

        const blockH = m.icon + m.gap + m.labelH;
        this.iconX = Math.round((m.cellW - m.icon) / 2);
        this.iconY = Math.round((m.cellH - blockH) / 2);

        // shows the keyboard selection, and the "a folder will be made here" hint while dragging
        this.halo = new St.Widget({style_class: 'cinnapad-halo', opacity: 0});
        const pad = Math.round(m.icon * 0.07);
        this.halo.set_position(this.iconX - pad, this.iconY - pad);
        this.halo.set_size(m.icon + pad * 2, m.icon + pad * 2);
        this.halo.set_pivot_point(0.5, 0.5);
        this.actor.add_actor(this.halo);

        this.label = new St.Label({
            text: item.name,
            style_class: 'cinnapad-label',
            style: `font-size: ${m.font / global.ui_scale}px;`,
        });
        this.label.clutter_text.ellipsize = EllipsizeMode.END;
        this.label.set_position(4, this.iconY + m.icon + m.gap);
        this.label.set_size(m.cellW - 8, m.labelH);
        this.label.visible = m.names;
        this.actor.add_actor(this.label);

        this._buildIcon();
        this.actor.connect('button-press-event', (a, event) => onPress(this, event));
    }

    _buildIcon() {
        if (this.icon)
            this.icon.destroy();
        this.icon = this.createIcon();
        this.icon.set_position(this.iconX, this.iconY);
        this.actor.add_actor(this.icon);
    }

    createIcon() {
        return this.item.kind === 'folder'
            ? folderIcon(this.item.apps, this.m.icon)
            : appIcon(this.item.app, this.m.icon);
    }

    update(item) {
        const changed = item.kind === 'folder' &&
            item.apps.map(a => a.id).join() !== this.item.apps.map(a => a.id).join();
        const renamed = item.name !== this.item.name;
        this.item = item;
        if (renamed)
            this.label.text = item.name;
        if (changed)
            this._buildIcon();
    }

    setPressed(pressed) {
        this.icon.ease({opacity: pressed ? 140 : 255, duration: 100,
                        mode: Clutter.AnimationMode.EASE_OUT_QUAD});
    }

    // Marks it as one of several picked items.
    setPicked(picked) {
        if (picked && !this.mark) {
            const size = Math.round(this.m.icon * 0.3);
            this.mark = new St.Icon({icon_name: 'object-select-symbolic', icon_type: St.IconType.SYMBOLIC,
                                     icon_size: Math.round(size * 0.6 / global.ui_scale),
                                     style_class: 'cinnapad-mark',
                                     style: `border-radius: ${Math.round(size / 2 / global.ui_scale)}px;`});
            this.mark.set_size(size, size);
            this.mark.set_position(this.iconX + this.m.icon - Math.round(size * 0.8), this.iconY - Math.round(size * 0.2));
            this.actor.add_actor(this.mark);
        } else if (!picked && this.mark) {
            this.mark.destroy();
            this.mark = null;
        }
    }

    setSelected(selected) {
        this.halo.remove_all_transitions();
        this.halo.set_scale(1, 1);
        this.halo.opacity = selected ? 255 : 0;
    }

    setDropTarget(on) {
        const grow = on ? 1.1 : 1;
        this.halo.ease({opacity: on ? 255 : 0, scale_x: grow, scale_y: grow, duration: 160,
                        mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        this.icon.set_pivot_point(0.5, 0.5);
        const scale = on ? (this.item.kind === 'folder' ? 1.1 : 0.82) : 1;
        this.icon.ease({scale_x: scale, scale_y: scale, duration: 160,
                        mode: Clutter.AnimationMode.EASE_OUT_QUAD});
    }
}

function appIcon(app, size) {
    const icon = app.create_icon_texture(Math.round(size / global.ui_scale));
    icon.set_size(size, size);
    return icon;
}

function folderIcon(apps, size) {
    const inset = Math.round(size * 0.04);
    const box = new St.Widget({width: size, height: size});
    const face = new St.Widget({
        style_class: 'cinnapad-folder-icon',
        style: `border-radius: ${Math.round(size * 0.22 / global.ui_scale)}px;`,
    });
    face.set_position(inset, inset);
    face.set_size(size - inset * 2, size - inset * 2);
    box.add_actor(face);

    const inner = size - inset * 2, pad = Math.round(inner * 0.13);
    const step = (inner - pad * 2) / MINI_PER_ROW;
    const mini = Math.floor(step * 0.84);
    apps.slice(0, MINI_PER_ROW * MINI_PER_ROW).forEach((a, i) => {
        const icon = appIcon(a.app, mini);
        icon.set_position(
            Math.round(pad + (i % MINI_PER_ROW) * step + (step - mini) / 2),
            Math.round(pad + Math.floor(i / MINI_PER_ROW) * step + (step - mini) / 2));
        face.add_actor(icon);
    });
    return box;
}

var PagedGrid = class PagedGrid {
    // params: columns, rows, metrics, side (margin left and right of the cells), vertical, onPress,
    // duration, stagePosition
    //
    // `page` is what is shown: a page when scrolling sideways, the top row when scrolling down.
    constructor(params) {
        Object.assign(this, params);
        this.perPage = this.columns * this.rows;
        this.pageW = this.columns * this.metrics.cellW + this.side * 2;
        this.height = this.rows * this.metrics.cellH;
        this.step = this.vertical ? this.metrics.cellH : this.pageW;
        this.axis = this.vertical ? 'translation_y' : 'translation_x';
        this.tiles = new Map(); // item id -> Tile
        this.order = [];        // tiles in the order shown
        this.page = 0;
        this.pages = 1;
        this.selected = null;

        this.actor = new St.Widget({clip_to_allocation: true, width: this.pageW, height: this.height});
        this.strip = new St.Widget();
        this.actor.add_actor(this.strip);

        this.dots = new St.BoxLayout({style_class: 'cinnapad-dots'});
        if (this.vertical) {
            this.bar = new St.Widget({style_class: 'cinnapad-scrollbar', width: 5 * global.ui_scale});
            this.bar.x = this.pageW - Math.round(this.side * 0.3) - this.bar.width;
            this.actor.add_actor(this.bar);
        }
    }

    setRows(rows) {
        this.rows = rows;
        this.perPage = this.columns * rows;
        this.height = this.actor.height = rows * this.metrics.cellH;
    }

    setItems(items, animate) {
        const old = this.tiles;
        this.tiles = new Map();
        this.order = items.map((item, i) => {
            let tile = old.get(item.id);
            const isNew = !tile;
            if (isNew) {
                tile = new Tile(item, this.metrics, this.onPress);
                this.strip.add_actor(tile.actor);
            } else {
                old.delete(item.id);
                tile.update(item);
            }
            this.tiles.set(item.id, tile);

            const column = i % this.columns, row = Math.floor(i / this.columns);
            const page = this.vertical ? row : Math.floor(i / this.perPage);
            const x = this.side + column * this.metrics.cellW + (this.vertical ? 0 : page * this.pageW);
            const y = (this.vertical ? row : row % this.rows) * this.metrics.cellH;
            const slides = this.vertical || tile.page === page;
            tile.page = page;
            tile.index = i;
            tile.x = x;
            tile.y = y;

            const {actor} = tile, opacity = tile.hidden ? 0 : 255;
            if (animate && !isNew && slides) {
                // Move it at once, shift it back visually, and animate only that shift. Animating
                // the position itself would lay out the whole screen again for every frame.
                const dx = actor.x + actor.translation_x - x, dy = actor.y + actor.translation_y - y;
                if (dx || dy) {
                    actor.set_position(x, y);
                    actor.remove_transition('translation-x');
                    actor.remove_transition('translation-y');
                    actor.set({translation_x: dx, translation_y: dy});
                    actor.ease({translation_x: 0, translation_y: 0, duration: this.duration(320),
                                mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
                }
            } else {
                actor.remove_all_transitions();
                actor.set_position(x, y);
                actor.set({translation_x: 0, translation_y: 0});
                if (animate && opacity) {
                    actor.opacity = 0;
                    actor.ease({opacity, duration: this.duration(250),
                                mode: Clutter.AnimationMode.EASE_OUT_QUAD});
                } else {
                    actor.opacity = opacity;
                }
            }
            return tile;
        });
        old.forEach(tile => {
            if (tile === this.selected)
                this.selected = null;
            tile.actor.destroy();
        });

        const rows = Math.ceil(items.length / this.columns);
        this.pages = this.vertical ? Math.max(1, rows - this.rows + 1)
            : Math.max(1, Math.ceil(items.length / this.perPage));
        this._buildIndicator(rows);
        this.goTo(Math.min(this.page, this.pages - 1), animate);
    }

    _buildIndicator(rows) {
        if (this.vertical) {
            this.bar.visible = this.pages > 1;
            this.bar.height = Math.round(this.height * this.rows / Math.max(rows, this.rows));
        } else {
            if (this.dots.get_n_children() !== this.pages) {
                this.dots.destroy_all_children();
                for (let i = 0; i < this.pages; i++) {
                    const dot = new St.Button({style_class: 'cinnapad-dot-button',
                                               child: new St.Widget({style_class: 'cinnapad-dot'})});
                    dot.connect('clicked', () => this.goTo(i, true));
                    this.dots.add_actor(dot);
                }
            }
            this.dots.opacity = this.pages > 1 ? 255 : 0;
        }
    }

    goTo(page, animate) {
        page = Math.max(0, Math.min(this.pages - 1, page));
        const changed = page !== this.page;
        this.page = page;
        this.dots.get_children().forEach((dot, i) => {
            dot.child.opacity = i === page ? 255 : 90;
        });
        const move = (actor, target, duration) => {
            if (animate) {
                actor.ease({[this.axis]: target, duration: this.duration(duration),
                            mode: Clutter.AnimationMode.EASE_OUT_QUINT});
            } else {
                actor.remove_all_transitions();
                actor[this.axis] = target;
            }
        };
        const duration = this.vertical ? 280 : 420;
        move(this.strip, -page * this.step, duration);
        if (this.vertical)
            move(this.bar, this._barOffset(page), duration);
        return changed;
    }

    _barOffset(row) {
        return this.pages > 1 ? Math.round((this.height - this.bar.height) * row / (this.pages - 1)) : 0;
    }

    // Scrolls down freely, for a touchpad. Follow up with settle().
    scrollPixels(pixels) {
        const max = (this.pages - 1) * this.step;
        const offset = Math.max(0, Math.min(max, pixels - this.strip.translation_y));
        this.strip.remove_all_transitions();
        this.bar.remove_all_transitions();
        this.strip.translation_y = -offset;
        this.bar.translation_y = this._barOffset(offset / this.step);
        this.page = Math.round(offset / this.step);
    }

    // Stops at a whole row.
    settle() {
        this.goTo(this.page, true);
    }

    isShown(tile) {
        return this.vertical ? tile.page >= this.page && tile.page < this.page + this.rows
            : tile.page === this.page;
    }

    // Scrolls as little as needed to show a tile.
    reveal(tile, animate) {
        if (!this.isShown(tile))
            this.goTo(this.vertical && tile.page > this.page ? tile.page - this.rows + 1 : tile.page, animate);
    }

    select(tile) {
        if (this.selected)
            this.selected.setSelected(false);
        this.selected = tile || null;
        if (tile) {
            tile.setSelected(true);
            this.reveal(tile, true);
        }
    }

    _firstShown() {
        return this.page * (this.vertical ? this.columns : this.perPage);
    }

    moveSelection(dx, dy) {
        if (!this.order.length)
            return;
        if (!this.selected) {
            this.select(this.order[this._firstShown()]);
            return;
        }
        const i = this.selected.index;
        let target;
        if (dx) {
            target = i + dx;
        } else {
            const row = Math.floor((i % this.perPage) / this.columns) + dy;
            if (!this.vertical && (row < 0 || row >= this.rows))
                return; // rows don't continue on the next page
            target = i + dy * this.columns;
            // going down into a shorter last row lands on its last icon
            const last = this.order.length - 1;
            if (target > last && Math.floor(last / this.columns) > Math.floor(i / this.columns))
                target = last;
        }
        if (this.order[target])
            this.select(this.order[target]);
    }

    // Where the cell of a tile is on the stage once any animation has finished.
    cellPosition(tile) {
        const [x, y] = this.stagePosition();
        return this.vertical ? [x + tile.x, y + tile.y - this.page * this.step]
            : [x + tile.x - this.page * this.step, y + tile.y];
    }

    iconCenter(tile) {
        const [x, y] = this.cellPosition(tile);
        return [x + tile.iconX + this.metrics.icon / 2, y + tile.iconY + this.metrics.icon / 2];
    }

    // Whether a point is on the icon or the name of a tile, and not in the space around them.
    isOn(tile, stageX, stageY) {
        const m = this.metrics, slack = m.icon * 0.05;
        const [cellX, cellY] = this.cellPosition(tile);
        const fromCenter = Math.abs(stageX - cellX - m.cellW / 2), y = stageY - cellY - tile.iconY;
        if (y < -slack || y > m.icon + m.gap + m.labelH)
            return false;
        if (fromCenter <= m.icon / 2 + slack)
            return true;
        if (!m.names || y < m.icon + m.gap)
            return false;
        const [, textW] = tile.label.clutter_text.get_preferred_width(-1);
        return fromCenter <= Math.min(textW, m.cellW - 8) / 2;
    }

    // The place in the order of the cell at this point, or -1. The cell may be empty.
    _cellAt(stageX, stageY) {
        const [vx, vy] = this.stagePosition();
        const col = Math.floor((stageX - vx - this.side) / this.metrics.cellW);
        const row = Math.floor((stageY - vy) / this.metrics.cellH);
        if (col < 0 || col >= this.columns || row < 0 || row >= this.rows)
            return -1;
        return this._firstShown() + row * this.columns + col;
    }

    // slack: how close to the icon's centre it must be, in icon sizes; leave out for the whole cell
    tileAt(stageX, stageY, slack) {
        const tile = this.order[this._cellAt(stageX, stageY)];
        if (tile && slack) {
            const reach = this.metrics.icon * slack;
            const [cx, cy] = this.iconCenter(tile);
            if (Math.abs(stageX - cx) > reach || Math.abs(stageY - cy) > reach)
                return null;
        }
        return tile || null;
    }

    // For reordering: where items dropped at this point should go, as a place among the other items.
    // `ids` are the dragged ones. Returns null when they should stay where they are.
    slotAt(stageX, stageY, ids) {
        const cell = this._cellAt(stageX, stageY);
        if (cell < 0)
            return null;
        const tile = this.order[cell];
        if (tile && ids.includes(tile.item.id))
            return null;
        const slot = tile ? cell + (stageX > this.iconCenter(tile)[0] ? 1 : 0) : this.order.length;
        return this.order.slice(0, slot).filter(t => !ids.includes(t.item.id)).length;
    }
};
