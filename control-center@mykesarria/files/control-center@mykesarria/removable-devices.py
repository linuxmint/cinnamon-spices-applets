# SPDX-License-Identifier: GPL-3.0-or-later
"""Run GIO media operations and GTK authentication outside the compositor.

Only backend identifiers cross the process boundary; passwords stay in GTK/GVfs.
No shell, sudo, forced unmount, device formatting or custom storage driver.
"""
import json
import sys

import gi
gi.require_version('Gtk', '3.0')
from gi.repository import Gio, GLib, Gtk


def root_uri(mount):
    return mount.get_root().get_uri() if mount else ''


def volume_identity(volume):
    root = volume.get_activation_root()
    return {'kind': 'volume', 'device': volume.get_identifier('unix-device') or '',
            'uuid': volume.get_uuid() or '', 'uri': root.get_uri() if root else ''}


def removable(volume=None, mount=None):
    drive = volume.get_drive() if volume else mount.get_drive()
    mounted = volume.get_mount() if volume else mount
    root = mounted.get_root() if mounted else volume.get_activation_root()
    if root and root.get_uri() == 'file:///':
        return False
    return bool((drive and (drive.is_removable() or drive.is_media_removable() or drive.can_eject())) or
                (root and root.get_uri().lower().startswith(('mtp://', 'gphoto2://', 'afc://'))))


def validate(request):
    if not isinstance(request, dict) or set(request) != {'action', 'target'}:
        raise ValueError('Invalid request')
    target = request['target']
    if request['action'] not in ('mount', 'unmount', 'eject') or not isinstance(target, dict):
        raise ValueError('Invalid operation')
    keys = {'kind', 'device', 'uuid', 'uri'} if target.get('kind') == 'volume' else {'kind', 'uri'}
    if target.get('kind') not in ('volume', 'mount') or set(target) != keys:
        raise ValueError('Invalid target')
    values = [target[key] for key in keys - {'kind'}]
    if not any(values) or any(not isinstance(v, str) or len(v) > 4096 or '\0' in v for v in values):
        raise ValueError('Invalid identity')


def resolve(monitor, target):
    if target['kind'] == 'volume':
        matches = [volume for volume in monitor.get_volumes()
                   if removable(volume=volume) and volume_identity(volume) == target]
        if len(matches) == 1:
            return matches[0], matches[0].get_mount()
    else:
        matches = [mount for mount in monitor.get_mounts()
                   if removable(mount=mount) and root_uri(mount) == target['uri']]
        if len(matches) == 1:
            return matches[0].get_volume(), matches[0]
    raise LookupError('Device absent or ambiguous')


def failure(error):
    if isinstance(error, GLib.Error):
        for code in (Gio.IOErrorEnum.CANCELLED, Gio.IOErrorEnum.FAILED_HANDLED):
            if error.matches(Gio.io_error_quark(), code):
                return {'status': 'cancelled'}
        for code, name in ((Gio.IOErrorEnum.PERMISSION_DENIED, 'PermissionDenied'),
                           (Gio.IOErrorEnum.TIMED_OUT, 'TimedOut'),
                           (Gio.IOErrorEnum.BUSY, 'Busy'),
                           (Gio.IOErrorEnum.NOT_SUPPORTED, 'NotSupported'),
                           (Gio.IOErrorEnum.NOT_FOUND, 'NoSuchDevice')):
            if error.matches(Gio.io_error_quark(), code):
                return {'status': 'error', 'error': name}
    return {'status': 'error', 'error': 'NoSuchDevice' if isinstance(error, LookupError) else 'DeviceOperationFailed'}


def perform(monitor, request):
    volume, mount = resolve(monitor, request['target'])
    action = request['action']
    if mount and mount.is_shadowed():
        raise LookupError('Mount is shadowed')
    if action == 'mount':
        if not volume or mount or not volume.can_mount():
            raise LookupError('Mount action is stale')
        target, method = volume, 'mount'
    else:
        if not mount:
            raise LookupError('Removal action is stale')
        drive = mount.get_drive() or (volume.get_drive() if volume else None)
        if action == 'eject':
            if drive and any(root_uri(item) == 'file:///' and item.get_drive() == drive
                             for item in monitor.get_mounts()):
                raise LookupError('Drive contains the root filesystem')
            if drive and drive.can_stop() and drive.get_start_stop_type() == Gio.DriveStartStopType.SHUTDOWN:
                target, method = drive, 'stop'
            else:
                target = next((item for item in (drive, volume, mount) if item and item.can_eject()), None)
                method = 'eject_with_operation'
        else:
            target = mount if mount.can_unmount() else None
            method = 'unmount_with_operation'
        if not target:
            raise LookupError('Removal capability is unavailable')
    operation = Gtk.MountOperation()
    cancellable = Gio.Cancellable()
    loop = GLib.MainLoop()
    result = None

    def completed(source, value):
        nonlocal result
        try:
            if getattr(source, method + '_finish')(value) is False:
                raise RuntimeError('Native operation failed')
            result = {'status': 'ok'}
            if action != 'mount':
                # Unmounting one volume does not certify an entire physical device.
                result['safeToRemove'] = action == 'eject' and source == drive
        except Exception as error:
            result = failure(error)
        loop.quit()

    try:
        flags = Gio.MountMountFlags.NONE if action == 'mount' else Gio.MountUnmountFlags.NONE
        getattr(target, method)(flags, operation, cancellable, completed)
        if result is None:
            loop.run()
        return result
    finally:
        cancellable.cancel()
        operation.emit('aborted')


def main():
    try:
        if len(sys.argv) != 2 or len(sys.argv[1]) > 16384:
            raise ValueError('Invalid arguments')
        request = json.loads(sys.argv[1])
        validate(request)
        if not Gtk.init_check()[0]:
            raise RuntimeError('Display unavailable')
        result = perform(Gio.VolumeMonitor.get(), request)
    except Exception as error:
        # Native messages can contain device paths or authentication details.
        result = failure(error)
    print(json.dumps(result))


if __name__ == '__main__':
    main()
