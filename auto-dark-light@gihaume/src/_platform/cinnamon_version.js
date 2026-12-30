const [_MAJOR, _MINOR, _PATCH] =
    imports.misc.config.PACKAGE_VERSION.split(".").map(Number);

/**
 * @param {number} major
 * @param {number} minor
 * @param {number} patch
 * @returns {boolean} `true` if the running Cinnamon is this version or a later one
 */
export function is_at_least(major, minor, patch) {
    if (_MAJOR !== major) return _MAJOR > major;
    if (_MINOR !== minor) return _MINOR > minor;
    return _PATCH >= patch;
}
