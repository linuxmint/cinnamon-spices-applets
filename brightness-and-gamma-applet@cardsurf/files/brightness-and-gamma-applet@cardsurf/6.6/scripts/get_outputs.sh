#!/usr/bin/env bash
QUERY=$(echo $(xrandr --query | grep " connected"))
echo $QUERY
exit 0
