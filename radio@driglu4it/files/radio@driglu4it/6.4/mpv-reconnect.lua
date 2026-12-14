-- Util to automatically reconnect on network change. 
-- Based on: https://github.com/mpv-player/mpv/issues/5793#issuecomment-2495268210 
local prev_pos = -1
local failed_id = nil

function reload_if_disconnected()
  local pos = mp.get_property_number('time-pos')
  if pos == nil then
    return
  end
  if pos == prev_pos then
    mp.commandv('loadfile', mp.get_property('path'), 'replace')
  else
    prev_pos = pos
  end
end

mp.register_event('end-file', function(event)
  failed_id = event.reason == 'error' and event.playlist_entry_id or nil
end)

mp.add_hook('on_after_end_file', 50, function(hook)
  local id = failed_id
  failed_id = nil
  if id == nil then
    return
  end
  hook:defer()
  mp.add_timeout(1, function()
    if mp.get_property_number('playlist-count') == 1 and mp.get_property_number('playlist/0/id') == id then
      mp.commandv('loadfile', mp.get_property('playlist/0/filename'), 'replace')
    end
    hook:cont()
  end)
end)

mp.add_periodic_timer(1, reload_if_disconnected)