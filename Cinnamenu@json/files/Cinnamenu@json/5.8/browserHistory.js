const Extension = imports.ui.extension;
const GLib = imports.gi.GLib;
const Util = imports.misc.util;

function _require(relPath) {
    if (Extension.getCurrentExtension) {
        var Me = Extension.getCurrentExtension();
        return Me.imports[relPath];
    } else {
        return require(relPath);
    }
}

const {getChromiumProfileDirs} = _require('./utils');

function searchBrowserProfile(applet, currentSearchId, path, appInfo, pattern) {
    return new Promise(function(resolve, reject) {
        if (currentSearchId != applet.currentSearchId) {
            resolve([]);
            return;
        }

        const full_path = GLib.build_filenamev([GLib.get_user_config_dir()].concat(path));
        if (!GLib.file_test(full_path + '/History', GLib.FileTest.EXISTS)) {
            resolve([]);
            return;
        }

        Util.spawn_async([applet.metadata.path + '/searchHistory.py', full_path, pattern], (results) => {
            if (currentSearchId != applet.currentSearchId) {
                resolve([]);
                return;
            }

            results = JSON.parse(results);
            results.forEach( result => {
                result.app = appInfo;
                if (!result.icon_filename) {//Use browser icon if no favicon available
                    result.gicon = appInfo.get_icon();
                }
                result.isSearchResult = true;
                result.deleteAfterUse = true;
                result.activate = () => Util.spawn(['xdg-open', result.uri]);
            });
            resolve(results);
        });
    });
}

function searchBrowserHistory(applet, currentSearchId, pattern, callback) {
    if (currentSearchId != applet.currentSearchId) {
        return;
    }

    const promises = [];
    let history = [];

    getChromiumProfileDirs().forEach( profilePath => {
        const path = profilePath[0];
        const appInfo = profilePath[1];

        const full_path = GLib.build_filenamev([GLib.get_user_config_dir()].concat(path));
        if (!GLib.file_test(full_path + '/History', GLib.FileTest.EXISTS)) {
            return;
        }
        promises.push(searchBrowserProfile(applet, currentSearchId, path, appInfo, pattern));
    });

    Promise.all(promises).then( results => {
        results.forEach( result => history = history.concat(result));
        if (history.length > 20) {
            history.length = 20;
        }
        callback(history);
    });

}


if (!Extension.getCurrentExtension) module.exports = {searchBrowserHistory};
