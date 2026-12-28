/*
 * Atlas Meteo — downloads, with Soup 3 (Cinnamon 6.0 and later) or Soup 2.4 (earlier versions).
 */

const Soup = imports.gi.Soup;
const GLib = imports.gi.GLib;

function newSession(userAgent, timeout) {
    return new Soup.Session({ user_agent: userAgent, timeout: timeout });
}

// Text content (UTF-8) of the address; error if the network fails or the response is not 200
function getText(session, url) {
    return new Promise((resolve, reject) => {
        let msg = Soup.Message.new("GET", url);
        if (!msg) { reject(new Error("invalid URL")); return; }
        let finish = (status, reason, data) => {
            if (status !== 200) throw new Error(status >= 100 ? "HTTP " + status : reason || "network error");
            resolve(new TextDecoder().decode(data()));
        };
        if (session.send_and_read_async) {
            session.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, null, (s, res) => {
                try {
                    let bytes = s.send_and_read_finish(res);
                    // status_code and not get_status(), which fails on codes missing from Soup.Status (429)
                    finish(msg.status_code, "", () => bytes.get_data());
                } catch (e) { reject(e); }
            });
        } else {
            session.queue_message(msg, (s, m) => {
                // below 100: a Soup error (name not found, timeout…), not a response from the server
                try { finish(m.status_code, m.reason_phrase, () => m.response_body.flatten().get_as_bytes().get_data()); }
                catch (e) { reject(e); }
            });
        }
    });
}

var exports_ = { newSession, getText };
