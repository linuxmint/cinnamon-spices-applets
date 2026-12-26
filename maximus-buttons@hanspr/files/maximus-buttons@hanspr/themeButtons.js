const Gio = imports.gi.Gio
const GLib = imports.gi.GLib
const ByteArray = imports.byteArray

// Builds a stylesheet whose close, minimize, maximize and restore
// buttons are the image buttons shipped by the active GTK theme.
// Returns null when that theme has no button images, so the applet
// can fall back to its Default button theme.
var ThemeButtons = class ThemeButtons {
    static prepare(options) {
        return new ThemeButtons()._prepare(options || {})
    }

    // Read the button images and box size out of a stylesheet the applet
    // already trusts (a bundled theme, or one this class just wrote).
    static describe(cssPath) {
        return new ThemeButtons()._describe(cssPath)
    }

    // Copy those images to a fresh cache directory whose path does not
    // contain "@". St keeps every stylesheet loaded earlier in the process,
    // and its cascade does not reliably let a new sheet replace an old
    // ".minimize" rule. The applet therefore paints with an inline style,
    // and an inline url is only safe when the path itself parses as one token.
    static publish(described, instanceId) {
        return new ThemeButtons()._publish(described, instanceId)
    }

    _describe(cssPath) {
        let css = this._readFile(cssPath)
        if (!css)
            return null
        css = css.replace(/\/\*[\s\S]*?\*\//g, "")
        let dir = this._dirname(cssPath)
        let faces = {
            width: 24,
            height: 24,
            images: {
                minimize: {},
                maximize: {},
                restore: {},
                close: {}
            }
        }
        let cursor = 0
        while (cursor < css.length) {
            let open = css.indexOf("{", cursor)
            if (open < 0)
                break
            let selector = css.slice(cursor, open)
            let close = css.indexOf("}", open)
            if (close < 0)
                break
            let body = css.slice(open + 1, close)
            this._readFaceRule(faces, selector, body, dir)
            cursor = close + 1
        }
        if (!faces.images.close.normal || !faces.images.minimize.normal || !faces.images.maximize.normal)
            return null
        return faces
    }

    _readFaceRule(faces, selector, body, dir) {
        let parts = selector.split(",")
        for (let i = 0; i < parts.length; i++) {
            let part = parts[i].trim()
            let size = part.match(/^\.window-button$/)
            if (size) {
                let width = body.match(/width:\s*([0-9]+)px/)
                let height = body.match(/height:\s*([0-9]+)px/)
                if (width)
                    faces.width = parseInt(width[1], 10)
                if (height)
                    faces.height = parseInt(height[1], 10)
                let margin = body.match(/margin:\s*[0-9]+(?:px)?\s+([0-9]+)px/)
                if (margin)
                    faces.sideMargin = parseInt(margin[1], 10)
                continue
            }
            let match = part.match(/^\.(minimize|maximize|restore|close)(?::(hover|active))?$/)
            if (!match)
                continue
            let url = body.match(/url\(\s*['"]?([^'")]+)['"]?\s*\)/)
            if (!url)
                continue
            let path = url[1]
            if (path.indexOf("data:") == 0)
                continue
            if (path.indexOf("file://") == 0)
                path = path.slice("file://".length)
            if (path.charAt(0) != "/")
                path = dir + "/" + path
            if (!GLib.file_test(path, GLib.FileTest.IS_REGULAR))
                continue
            let state = match[2] || "normal"
            faces.images[match[1]][state] = path
        }
    }

    _publish(described, instanceId) {
        if (!described)
            return null
        let serial = String(Date.now())
        let id = String(instanceId == null ? "0" : instanceId).replace(/[^A-Za-z0-9_-]/g, "_")
        let root = GLib.build_filenamev([
            GLib.get_user_cache_dir(),
            "cinnamon",
            "mb-buttons",
            id
        ])
        this._mkdir(root)
        this._emptyDir(root)
        let images = {
            minimize: {},
            maximize: {},
            restore: {},
            close: {}
        }
        let kinds = ["minimize", "maximize", "restore", "close"]
        let states = ["normal", "hover", "active"]
        for (let k = 0; k < kinds.length; k++) {
            for (let s = 0; s < states.length; s++) {
                let src = described.images[kinds[k]][states[s]]
                if (!src)
                    continue
                let dest = GLib.build_filenamev([
                    root,
                    kinds[k] + "-" + states[s] + "-" + serial + this._extension(src)
                ])
                try {
                    this._copyFile(src, dest)
                } catch (e) {
                    continue
                }
                if (GLib.file_test(dest, GLib.FileTest.IS_REGULAR))
                    images[kinds[k]][states[s]] = dest
            }
        }
        if (!images.close.normal || !images.minimize.normal || !images.maximize.normal)
            return null
        return {
            width: described.width,
            height: described.height,
            sideMargin: described.sideMargin,
            images: images
        }
    }

    _emptyDir(path) {
        let dir = Gio.File.new_for_path(path)
        let enumerator = null
        try {
            enumerator = dir.enumerate_children("standard::name", Gio.FileQueryInfoFlags.NONE, null)
        } catch (e) {
            return
        }
        let info = null
        while ((info = enumerator.next_file(null))) {
            try {
                dir.get_child(info.get_name())['delete'](null)
            } catch (e) {
            }
        }
        try {
            enumerator.close(null)
        } catch (e) {
        }
    }

    _prepare(options) {
        let located = this._locateTheme(options)
        if (!located)
            return null

        let preferDark = this._preferDark(located.name)
        let instanceKey = String(options.instanceId == null ? "0" : options.instanceId).replace(/[^A-Za-z0-9_-]/g, "_")
        let packed = null
        let box = { width: options.buttonSize || 16, height: options.buttonSize || 16, side: 0 }
        let stride = 0

        // Cinnamon paints title bars from the GTK theme. Metacity and xfwm
        // assets are a different decoration set, so they are used only when
        // the GTK theme never describes title buttons.
        let styles = this._collectStyles(located.path, preferDark)
        let gtkDrawsTitleButtons = false
        for (let i = 0; i < styles.length; i++) {
            let text = styles[i].text || ""
            if (text.indexOf("titlebutton") >= 0 || text.indexOf("windowcontrols") >= 0)
                gtkDrawsTitleButtons = true
            let fromTheme = this._titleButtonBox(text)
            if (fromTheme) {
                fromTheme.side = box.side
                box = fromTheme
            }
            let nextStride = this._headerButtonStride(text)
            if (nextStride)
                stride = nextStride
            let parsed = this._imagesFromCss(text)
            if (!this._hasCore(parsed))
                continue
            let cacheDir = this._cacheDir(located, preferDark, box.width + "x" + box.height, styles[i].stamp || "css")
            packed = this._materializeCssImages(parsed, styles[i].source, cacheDir)
            if (packed)
                break
        }

        if (!packed && !gtkDrawsTitleButtons) {
            let fromFiles = this._imagesFromFiles(located.path, preferDark)
            if (this._hasCore(fromFiles)) {
                let cacheDir = this._cacheDir(located, preferDark, box.width + "x" + box.height, "files-" + this._treeStamp(located.path))
                packed = this._materializeFileImages(fromFiles, cacheDir)
            }
        }

        if (!packed)
            return null

        // Title-bar buttons sit in the wider headerbar button slot (22px on
        // Mojave) while the circle itself stays at the titlebutton size.
        // The extra width is split into side margins so the circles keep
        // their size and land on the same pitch as the window.
        if (stride > box.width)
            box.side = Math.round((stride - box.width) / 2)
        else
            box.side = 0

        let cssPath = GLib.build_filenamev([packed.dir, "style-" + instanceKey + ".css"])
        this._writeText(cssPath, this._imageCss(packed.images, box, located.name))
        return this._result(cssPath, "images", located, box.width)
    }

    // The size GTK uses for the traffic-light buttons, usually min-width
    // and min-height on button.titlebutton. Later rules win, same as CSS.
    _titleButtonBox(css) {
        if (!css)
            return null
        css = css.replace(/\/\*[\s\S]*?\*\//g, "")
        let width = 0
        let height = 0
        let cursor = 0
        while (cursor < css.length) {
            let open = css.indexOf("{", cursor)
            if (open < 0)
                break
            let selector = css.slice(cursor, open)
            let close = css.indexOf("}", open)
            if (close < 0)
                break
            let body = css.slice(open + 1, close)
            cursor = close + 1
            if (selector.indexOf("titlebutton") < 0 && selector.indexOf("windowcontrols") < 0)
                continue
            if (selector.indexOf(":disabled") >= 0 || selector.indexOf(":backdrop") >= 0)
                continue
            if (selector.indexOf("appmenu") >= 0 || selector.indexOf("separator") >= 0)
                continue
            let w = body.match(/(?:^|[\s;])min-width:\s*([0-9]+)px/)
            let h = body.match(/(?:^|[\s;])min-height:\s*([0-9]+)px/)
            if (w)
                width = parseInt(w[1], 10)
            if (h)
                height = parseInt(h[1], 10)
        }
        if (width < 8 || width > 48)
            width = 0
        if (height < 8 || height > 48)
            height = 0
        if (!width && !height)
            return null
        if (!width)
            width = height
        if (!height)
            height = width
        return { width: width, height: height }
    }

    // The slot each headerbar button is given, before the tighter
    // titlebutton min-width shrinks the artwork itself.
    _headerButtonStride(css) {
        if (!css)
            return 0
        css = css.replace(/\/\*[\s\S]*?\*\//g, "")
        let stride = 0
        let cursor = 0
        while (cursor < css.length) {
            let open = css.indexOf("{", cursor)
            if (open < 0)
                break
            let selector = css.slice(cursor, open)
            let close = css.indexOf("}", open)
            if (close < 0)
                break
            let body = css.slice(open + 1, close)
            cursor = close + 1
            let parts = selector.split(",")
            let matched = false
            for (let i = 0; i < parts.length; i++) {
                let part = parts[i].trim()
                if (part == "headerbar button" || part == ".titlebar button")
                    matched = true
            }
            if (!matched)
                continue
            let w = body.match(/min-width:\s*([0-9]+)px/)
            if (!w)
                continue
            let value = parseInt(w[1], 10)
            if (value >= 8 && value <= 64)
                stride = value
        }
        return stride
    }

    _result(cssPath, mode, located, buttonSize) {
        return {
            cssPath: cssPath,
            mode: mode,
            themeName: located.name,
            themePath: located.path,
            buttonSize: buttonSize,
            iconSize: Math.max(12, buttonSize - 8)
        }
    }

    _locateTheme(options) {
        if (options.themePath && GLib.file_test(options.themePath, GLib.FileTest.IS_DIR)) {
            return {
                name: options.themeName || GLib.path_get_basename(options.themePath),
                path: options.themePath
            }
        }

        let names = []
        let push = (name) => {
            if (name && names.indexOf(name) < 0)
                names.push(name)
        }

        push(options.themeName)
        push(this._settingsString("org.cinnamon.desktop.interface", "gtk-theme"))
        push(this._settingsString("org.gnome.desktop.interface", "gtk-theme"))
        push(this._iniThemeName())
        push(this._settingsString("org.cinnamon.desktop.interface", "gtk-theme-backup"))
        push(this._settingsString("org.cinnamon.theme", "name"))
        push(this._settingsString("org.cinnamon.desktop.wm.preferences", "theme"))

        let roots = this._themeRoots()
        for (let n = 0; n < names.length; n++) {
            for (let r = 0; r < roots.length; r++) {
                let path = GLib.build_filenamev([roots[r], names[n]])
                if (GLib.file_test(path, GLib.FileTest.IS_DIR))
                    return { name: names[n], path: path }
            }
        }
        return null
    }

    _settingsString(schema, key) {
        try {
            let settings = new Gio.Settings({ schema_id: schema })
            return settings.get_string(key)
        } catch (e) {
            return null
        }
    }

    _iniThemeName() {
        let path = GLib.build_filenamev([GLib.get_home_dir(), ".config", "gtk-3.0", "settings.ini"])
        let text = this._readFile(path)
        let match = text.match(/^\s*gtk-theme-name\s*=\s*(\S+)/m)
        return match ? match[1] : null
    }

    _themeRoots() {
        let roots = []
        let push = (path) => {
            if (path && roots.indexOf(path) < 0)
                roots.push(path)
        }
        push(GLib.build_filenamev([GLib.get_user_data_dir(), "themes"]))
        push(GLib.build_filenamev([GLib.get_home_dir(), ".themes"]))
        let system = []
        try {
            system = GLib.get_system_data_dirs()
        } catch (e) {
            system = []
        }
        for (let i = 0; i < system.length; i++)
            push(GLib.build_filenamev([system[i], "themes"]))
        push("/usr/local/share/themes")
        push("/usr/share/themes")
        return roots
    }

    _preferDark(themeName) {
        if (themeName && /dark/i.test(themeName))
            return true
        if (themeName && /light/i.test(themeName))
            return false
        let scheme = this._settingsString("org.gnome.desktop.interface", "color-scheme")
        return scheme == "prefer-dark"
    }

    _collectStyles(themePath, preferDark) {
        let found = []
        let names = preferDark ? ["gtk-dark.css", "gtk.css"] : ["gtk.css", "gtk-dark.css"]
        let subs = ["gtk-3.0", "gtk-4.0"]
        for (let s = 0; s < subs.length; s++) {
            let dir = GLib.build_filenamev([themePath, subs[s]])
            if (!GLib.file_test(dir, GLib.FileTest.IS_DIR))
                continue
            let gresPath = GLib.build_filenamev([dir, "gtk.gresource"])
            let resource = null
            if (GLib.file_test(gresPath, GLib.FileTest.IS_REGULAR)) {
                try {
                    resource = Gio.Resource.load(gresPath)
                } catch (e) {
                    resource = null
                }
            }
            for (let n = 0; n < names.length; n++) {
                let loaded = this._loadOneStylesheet(dir, names[n], resource, gresPath)
                if (loaded)
                    found.push(loaded)
            }
        }
        return found
    }

    _loadOneStylesheet(dir, name, resource, gresPath) {
        let filePath = GLib.build_filenamev([dir, name])
        let text = ""
        let stamp = "0"
        if (GLib.file_test(filePath, GLib.FileTest.IS_REGULAR)) {
            text = this._readFile(filePath)
            stamp = String(this._mtime(filePath))
        }

        let imported = this._resourceImportPath(text)
        if (resource && imported) {
            let fromResource = this._resourceText(resource, imported)
            if (fromResource) {
                return {
                    text: fromResource,
                    stamp: String(this._mtime(gresPath)),
                    source: { type: "resource", resource: resource, base: this._dirname(imported) }
                }
            }
        }

        if (resource && (text.length < 800 || text.indexOf("titlebutton") < 0 && text.indexOf("windowcontrols") < 0)) {
            let guesses = [
                "/org/gnome/theme/" + name,
                "/com/ubuntu/themes/" + name
            ]
            for (let i = 0; i < guesses.length; i++) {
                let fromResource = this._resourceText(resource, guesses[i])
                if (fromResource) {
                    return {
                        text: fromResource,
                        stamp: String(this._mtime(gresPath)),
                        source: { type: "resource", resource: resource, base: this._dirname(guesses[i]) }
                    }
                }
            }
        }

        if (!text)
            return null
        return {
            text: text,
            stamp: stamp,
            source: { type: "file", base: dir }
        }
    }

    _resourceImportPath(text) {
        if (!text)
            return null
        if (text.length > 4000 && (text.indexOf("titlebutton") >= 0 || text.indexOf("windowcontrols") >= 0))
            return null
        let match = text.match(/@import\s+url\(\s*["']?resource:\/\/([^"')]+)["']?\s*\)/)
        if (!match)
            return null
        let path = match[1]
        if (path.charAt(0) != "/")
            path = "/" + path
        return path
    }

    _resourceText(resource, path) {
        try {
            let bytes = resource.lookup_data(path, Gio.ResourceLookupFlags.NONE)
            return this._bytesToString(bytes)
        } catch (e) {
            return null
        }
    }

    _imagesFromCss(css) {
        let images = this._emptyImages()
        let rules = this._parseRules(css)
        for (let i = 0; i < rules.length; i++) {
            let urls = this._pickUrls(rules[i].body)
            if (!urls)
                continue
            let selectors = rules[i].selector.split(",")
            for (let s = 0; s < selectors.length; s++) {
                let part = selectors[s]
                let kind = this._buttonKind(part)
                if (!kind)
                    continue
                if (kind == "maximize" && (part.indexOf(".maximized") >= 0 || part.indexOf(".fullscreen") >= 0))
                    kind = "restore"
                let state = this._buttonState(part)
                if (!state)
                    continue
                if (!images[kind][state])
                    images[kind][state] = urls
            }
        }
        this._fillRestore(images)
        return images
    }

    _parseRules(css) {
        css = css.replace(/\/\*[\s\S]*?\*\//g, "")
        let rules = []
        let stack = []
        let bufStart = 0
        let record = (selector, body) => {
            if (!selector || !body)
                return
            if (body.indexOf("background-image") < 0 || body.indexOf("url(") < 0)
                return
            rules.push({ selector: selector, body: body })
        }
        for (let i = 0; i < css.length; i++) {
            let ch = css.charAt(i)
            if (ch == "{") {
                let raw = css.slice(bufStart, i)
                let semi = raw.lastIndexOf(";")
                let prelude = semi >= 0 ? raw.slice(0, semi + 1) : ""
                let selector = (semi >= 0 ? raw.slice(semi + 1) : raw).trim()
                if (stack.length)
                    record(stack.join(" "), prelude)
                stack.push(selector)
                bufStart = i + 1
            } else if (ch == "}") {
                let body = css.slice(bufStart, i)
                if (stack.length)
                    record(stack.join(" "), body)
                stack.pop()
                bufStart = i + 1
            }
        }
        return rules
    }

    _buttonKind(selector) {
        let match = selector.match(/titlebutton\.(close|minimize|maximize)(?![-\w])/)
        if (match)
            return match[1]
        if (selector.indexOf("windowcontrols") >= 0) {
            match = selector.match(/\bbutton\.(close|minimize|maximize)(?![-\w])/)
            if (match)
                return match[1]
        }
        return null
    }

    _buttonState(selector) {
        if (selector.indexOf(":backdrop") >= 0 || selector.indexOf(":disabled") >= 0)
            return null
        if (selector.indexOf(":active") >= 0 || selector.indexOf(":checked") >= 0)
            return "active"
        if (selector.indexOf(":hover") >= 0)
            return "hover"
        return "normal"
    }

    _pickUrls(body) {
        let urls = []
        let re = /url\(\s*["']?([^"')]+)["']?\s*\)/g
        let match
        while ((match = re.exec(body))) {
            let url = match[1]
            if (url.indexOf("data:") == 0)
                continue
            urls.push(url)
        }
        if (!urls.length)
            return null
        let hi = null
        let lo = null
        for (let i = 0; i < urls.length; i++) {
            if (urls[i].indexOf("@2") >= 0)
                hi = urls[i]
            else
                lo = urls[i]
        }
        if (!lo)
            lo = hi
        if (!hi)
            hi = lo
        return { hi: hi, lo: lo }
    }

    _hasCore(images) {
        return !!(images && images.close.normal && images.minimize.normal && images.maximize.normal)
    }

    _fillRestore(images) {
        if (!images.restore.normal && images.maximize.normal) {
            images.restore.normal = images.maximize.normal
            images.restore.hover = images.restore.hover || images.maximize.hover
            images.restore.active = images.restore.active || images.maximize.active
        }
    }

    _emptyImages() {
        return {
            close: {},
            minimize: {},
            maximize: {},
            restore: {}
        }
    }

    _materializeCssImages(parsed, source, cacheDir) {
        this._mkdir(cacheDir)
        let out = this._emptyImages()
        let kinds = ["close", "minimize", "maximize", "restore"]
        let states = ["normal", "hover", "active"]
        for (let k = 0; k < kinds.length; k++) {
            for (let s = 0; s < states.length; s++) {
                let urls = parsed[kinds[k]][states[s]]
                if (!urls)
                    continue
                let file = this._materializeUrl(urls, source, cacheDir, kinds[k] + "-" + states[s])
                if (file)
                    out[kinds[k]][states[s]] = file
            }
        }
        if (!this._hasCore(out))
            return null
        this._fillRestore(out)
        return { dir: cacheDir, images: out }
    }

    _materializeUrl(urls, source, cacheDir, stem) {
        // The title bar uses the @2 bitmap on a hidpi screen and draws it
        // inside the 16px button. The 1x file is only a fallback.
        let order = []
        if (urls.hi)
            order.push(urls.hi)
        if (urls.lo && order.indexOf(urls.lo) < 0)
            order.push(urls.lo)
        for (let i = 0; i < order.length; i++) {
            let stored = this._storeUrl(order[i], source, cacheDir, stem)
            if (stored)
                return stored
        }
        return null
    }

    _storeUrl(url, source, cacheDir, stem) {
        let ext = this._extension(url)
        // Keep the @2 file under its own name. An older 1x copy may already
        // sit beside it, and that copy must not be reused.
        let mark = url.indexOf("@2") >= 0 ? "@2" : ""
        let destName = stem + mark + ext
        let dest = GLib.build_filenamev([cacheDir, destName])
        try {
            if (source.type == "resource") {
                let resPath = this._resolveResourcePath(source.base, url)
                let bytes = null
                try {
                    bytes = source.resource.lookup_data(resPath, Gio.ResourceLookupFlags.NONE)
                } catch (e) {
                    bytes = null
                }
                if (!bytes && resPath.charAt(0) != "/") {
                    try {
                        bytes = source.resource.lookup_data("/" + resPath, Gio.ResourceLookupFlags.NONE)
                    } catch (e) {
                        bytes = null
                    }
                }
                if (!bytes)
                    return null
                if (!this._fileReady(dest))
                    this._writeBytes(bytes, dest)
            } else {
                let filePath = this._resolveFilePath(source.base, url)
                if (!filePath || !GLib.file_test(filePath, GLib.FileTest.IS_REGULAR))
                    return null
                if (!this._fileReady(dest))
                    this._copyFile(filePath, dest)
            }
        } catch (e) {
            return null
        }
        if (!this._fileReady(dest))
            return null
        return destName
    }

    _resolveResourcePath(base, url) {
        if (url.indexOf("resource://") == 0) {
            url = url.slice("resource://".length)
            if (url.charAt(0) != "/")
                url = "/" + url
            return url
        }
        if (url.charAt(0) == "/")
            return url
        while (url.indexOf("./") == 0)
            url = url.slice(2)
        if (base.charAt(base.length - 1) != "/")
            base = base + "/"
        return base + url
    }

    _resolveFilePath(base, url) {
        if (url.indexOf("file://") == 0)
            url = url.slice("file://".length)
        if (url.charAt(0) == "/")
            return url
        while (url.indexOf("./") == 0)
            url = url.slice(2)
        return GLib.build_filenamev([base, url])
    }

    _imagesFromFiles(themePath, preferDark) {
        let images = this._emptyImages()
        let dirs = [
            GLib.build_filenamev([themePath, "metacity-1"]),
            GLib.build_filenamev([themePath, "xfwm4"]),
            GLib.build_filenamev([themePath, "gtk-3.0", "assets"]),
            GLib.build_filenamev([themePath, "gtk-3.0"]),
            GLib.build_filenamev([themePath, "gtk-4.0", "assets"]),
            GLib.build_filenamev([themePath, "gtk-4.0"])
        ]
        let table = {
            close: {
                normal: ["close_focused_normal", "close_focused", "close-active", "close", "titlebutton-close"],
                hover: ["close_focused_prelight", "close-prelight", "close_prelight", "titlebutton-close-hover"],
                active: ["close_focused_pressed", "close-pressed", "close_pressed", "titlebutton-close-active"]
            },
            minimize: {
                normal: ["minimize_focused_normal", "minimize_focused", "hide-active", "minimize", "min", "titlebutton-minimize"],
                hover: ["minimize_focused_prelight", "hide-prelight", "titlebutton-minimize-hover"],
                active: ["minimize_focused_pressed", "hide-pressed", "titlebutton-minimize-active"]
            },
            maximize: {
                normal: ["maximize_focused_normal", "maximize_focused", "maximize-active", "maximize", "max", "titlebutton-maximize"],
                hover: ["maximize_focused_prelight", "maximize-prelight", "titlebutton-maximize-hover"],
                active: ["maximize_focused_pressed", "maximize-pressed", "titlebutton-maximize-active"]
            },
            restore: {
                normal: ["unmaximize_focused_normal", "unmaximize_focused", "maximize-toggled-active", "unmaximize", "restore", "titlebutton-restore"],
                hover: ["unmaximize_focused_prelight", "maximize-toggled-prelight", "titlebutton-restore-hover"],
                active: ["unmaximize_focused_pressed", "maximize-toggled-pressed", "titlebutton-restore-active"]
            }
        }
        let kinds = ["close", "minimize", "maximize", "restore"]
        let states = ["normal", "hover", "active"]
        for (let k = 0; k < kinds.length; k++) {
            for (let s = 0; s < states.length; s++) {
                let found = this._findAsset(dirs, table[kinds[k]][states[s]], preferDark)
                if (found)
                    images[kinds[k]][states[s]] = found
            }
        }
        this._fillRestore(images)
        return images
    }

    _findAsset(dirs, stems, preferDark) {
        let exts = [".png", ".svg"]
        for (let d = 0; d < dirs.length; d++) {
            if (!GLib.file_test(dirs[d], GLib.FileTest.IS_DIR))
                continue
            for (let s = 0; s < stems.length; s++) {
                let names = preferDark ? [stems[s] + "-dark", stems[s]] : [stems[s]]
                for (let n = 0; n < names.length; n++) {
                    for (let e = 0; e < exts.length; e++) {
                        let path = GLib.build_filenamev([dirs[d], names[n] + exts[e]])
                        if (GLib.file_test(path, GLib.FileTest.IS_REGULAR))
                            return path
                    }
                }
            }
        }
        return null
    }

    _materializeFileImages(parsed, cacheDir) {
        this._mkdir(cacheDir)
        let out = this._emptyImages()
        let kinds = ["close", "minimize", "maximize", "restore"]
        let states = ["normal", "hover", "active"]
        for (let k = 0; k < kinds.length; k++) {
            for (let s = 0; s < states.length; s++) {
                let src = parsed[kinds[k]][states[s]]
                if (!src)
                    continue
                let destName = kinds[k] + "-" + states[s] + this._extension(src)
                let dest = GLib.build_filenamev([cacheDir, destName])
                try {
                    if (!this._fileReady(dest))
                        this._copyFile(src, dest)
                } catch (e) {
                    continue
                }
                if (this._fileReady(dest))
                    out[kinds[k]][states[s]] = destName
            }
        }
        if (!this._hasCore(out))
            return null
        this._fillRestore(out)
        return { dir: cacheDir, images: out }
    }

    _cacheDir(located, preferDark, buttonSize, stamp) {
        let key = [located.name, preferDark ? "dark" : "light", String(buttonSize), String(stamp)].join("-")
        key = key.replace(/[^A-Za-z0-9._-]/g, "_")
        return GLib.build_filenamev([
            GLib.get_user_cache_dir(),
            "cinnamon",
            "maximus-buttons@hanspr",
            key
        ])
    }

    _imageCss(images, box, themeName) {
        let lines = []
        lines.push("/* Window buttons from " + themeName + " */")
        lines.push(this._buttonBoxCss(box.width, box.height, box.side || 0))
        let kinds = ["minimize", "maximize", "restore", "close"]
        for (let k = 0; k < kinds.length; k++) {
            let set = images[kinds[k]]
            if (!set || !set.normal)
                continue
            lines.push("." + kinds[k] + " {")
            lines.push('    background-image: url("' + set.normal + '");')
            lines.push("}")
            if (set.hover) {
                lines.push("." + kinds[k] + ":hover {")
                lines.push('    background-image: url("' + set.hover + '");')
                lines.push("}")
            }
            if (set.active) {
                lines.push("." + kinds[k] + ":active {")
                lines.push('    background-image: url("' + set.active + '");')
                lines.push("}")
            }
        }
        return lines.join("\n") + "\n"
    }

    _buttonBoxCss(width, height, side) {
        return [
            ".window-button {",
            "    width: " + width + "px;",
            "    height: " + height + "px;",
            "    margin: 0px " + side + "px;",
            "    padding: 0px;",
            "    border-radius: 0;",
            "    background-color: transparent;",
            "    background-size: contain;",
            "    background-repeat: no-repeat;",
            "    background-position: center;",
            "    box-shadow: none;",
            "    border-width: 0;",
            "}"
        ].join("\n")
    }

    _extension(path) {
        let clean = path.split("?")[0]
        let dot = clean.lastIndexOf(".")
        if (dot < 0)
            return ".png"
        let ext = clean.slice(dot).toLowerCase()
        if (ext == ".png" || ext == ".svg" || ext == ".jpg" || ext == ".jpeg" || ext == ".webp")
            return ext
        return ".png"
    }

    _dirname(path) {
        let slash = path.lastIndexOf("/")
        if (slash <= 0)
            return "/"
        return path.slice(0, slash)
    }

    _mtime(path) {
        try {
            let info = Gio.File.new_for_path(path).query_info("time::modified", Gio.FileQueryInfoFlags.NONE, null)
            return info.get_attribute_uint64("time::modified")
        } catch (e) {
            return 0
        }
    }

    _treeStamp(themePath) {
        let paths = [
            GLib.build_filenamev([themePath, "metacity-1"]),
            GLib.build_filenamev([themePath, "xfwm4"])
        ]
        let newest = 0
        for (let i = 0; i < paths.length; i++) {
            let mtime = this._mtime(paths[i])
            if (mtime > newest)
                newest = mtime
        }
        return String(newest)
    }

    _mkdir(path) {
        if (!GLib.file_test(path, GLib.FileTest.IS_DIR))
            GLib.mkdir_with_parents(path, 0o755)
    }

    _fileReady(path) {
        if (!GLib.file_test(path, GLib.FileTest.IS_REGULAR))
            return false
        try {
            let info = Gio.File.new_for_path(path).query_info("standard::size", Gio.FileQueryInfoFlags.NONE, null)
            return info.get_size() > 32
        } catch (e) {
            return false
        }
    }

    _readFile(path) {
        try {
            let [ok, contents] = GLib.file_get_contents(path)
            if (!ok || contents == null)
                return ""
            return ByteArray.toString(contents)
        } catch (e) {
            return ""
        }
    }

    _bytesToString(bytes) {
        if (!bytes)
            return ""
        if (bytes.toArray)
            return ByteArray.toString(bytes.toArray())
        return ByteArray.toString(bytes.get_data())
    }

    _writeText(path, text) {
        GLib.file_set_contents(path, text)
    }

    _writeBytes(bytes, dest) {
        let file = Gio.File.new_for_path(dest)
        let stream = file.replace(null, false, Gio.FileCreateFlags.NONE, null)
        stream.write_bytes(bytes, null)
        stream.close(null)
    }

    _copyFile(src, dest) {
        let file = Gio.File.new_for_path(src)
        let loaded = file.load_bytes(null)
        let bytes = loaded.length != null ? loaded[0] : loaded
        this._writeBytes(bytes, dest)
    }
}
