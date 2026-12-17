#!/usr/bin/env bash

function restart_applet() {
    ### Pause 1 second:
    sleep 1 ;
    ### Restarts the sound150 applet:
    dbus-send --session --dest=org.Cinnamon.LookingGlass --type=method_call /org/Cinnamon/LookingGlass org.Cinnamon.LookingGlass.ReloadExtension string:'sound150@claudiux' string:'APPLET' ;
}

### Installs imagemagick with password dialog:
[ -x /usr/bin/pkexec ] && {
    [ -x /usr/bin/pkcon ] && {
        pkexec pkcon -y install imagemagick ;
        restart_applet ;
        exit 0
    }

    [ -x /usr/bin/pkgcli ] && {
        pkexec pkgcli -y install imagemagick ;
        restart_applet ;
        exit 0
    }
}

[ -x /usr/bin/apturl ] && {
    apturl apt:imagemagick ;
    restart_applet ;
    exit 0
}

### Request manual installation of imagemagick:
export TEXTDOMAIN="sound150@claudiux"
export TEXTDOMAINDIR="${HOME}/.local/share/locale"
TITLE=$(gettext "Package needed!")
MESSAGE=$(gettext "Please install: imagemagick")
[ -x /usr/bin/notify-send ] && {
    notify-send --urgency=critical --icon=system-software-install "${TITLE}" "${MESSAGE}"
}

exit 0
