#!/usr/bin/env bash

function restart_applet() {
    ### Pause 1 second:
    sleep 1 ;
    ### Restarts the sound150 applet:
    dbus-send --session --dest=org.Cinnamon.LookingGlass --type=method_call /org/Cinnamon/LookingGlass org.Cinnamon.LookingGlass.ReloadExtension string:'sound150@claudiux' string:'APPLET' ;
}

### Installs playerctl with password dialog:
[ -x /usr/bin/pkexec ] && {
    [ -x /usr/bin/pkcon ] && {
        pkexec pkcon -y install playerctl ;
        restart_applet ;
        exit 0
    }

    [ -x /usr/bin/pkgcli ] && {
        pkexec pkgcli -y install playerctl ;
        restart_applet ;
        exit 0
    }
}

[ -x /usr/bin/apturl ] && {
    apturl apt:playerctl ;
    restart_applet ;
    exit 0
}

### Request manual installation of playerctl:
export TEXTDOMAIN="sound150@claudiux"
export TEXTDOMAINDIR="${HOME}/.local/share/locale"
TITLE=$(gettext "Package needed!")
MESSAGE=$(gettext "Please install: playerctl")
[ -x /usr/bin/notify-send ] && {
    notify-send --urgency=critical --icon=system-software-install "${TITLE}" "${MESSAGE}"
}

exit 0
