// Grades.com Reviews: shared code for the Cinnamon desklet and applet.
//
// Everything here is plain JavaScript with no Cinnamon imports, except
// soupTransport(), which looks up Soup only when it is called. That keeps the
// API and formatting logic testable outside Cinnamon (see test/ in the source
// repository). The same file ships in both spices.
//
// Read-only: it only sends GET requests to the Grades.com Reviews API and never
// posts, replies or contacts anyone. The API key is sent only in the
// Authorization header to API_BASE and is never logged.

var API_BASE = "https://app.grades.com/api/v1";
var DASHBOARD_URL = "https://my.grades.com";
var KEY_URL = "https://my.grades.com/connect";
var MAX_BUSINESSES = 10;
var MAX_REVIEWS = 10;
var TIMEOUT_SECONDS = 20;

var UUID_PATTERN = /^[0-9a-fA-F-]{8,64}$/;

// Make customer-written text safe and short for one label.
function cleanText(text, limit) {
    let out = String(text === undefined || text === null ? "" : text);
    out = out.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, " ");
    out = out.replace(/\s+/g, " ").trim();
    if (limit && out.length > limit) {
        out = out.slice(0, limit - 1).trim() + "\u2026";
    }
    return out;
}

function formatRating(value) {
    let number = Number(value);
    if (value === null || value === undefined || value === "" || !isFinite(number)) {
        return "-";
    }
    return number.toFixed(1);
}

function formatCount(value) {
    let number = Math.max(0, Math.floor(Number(value) || 0));
    return String(number).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function starString(rating) {
    let number = Math.round(Number(rating));
    if (!isFinite(number)) {
        return "";
    }
    number = Math.max(0, Math.min(5, number));
    return "\u2605".repeat(number) + "\u2606".repeat(5 - number);
}

function parseTime(stamp) {
    if (!stamp) {
        return NaN;
    }
    return Date.parse(String(stamp));
}

// "5m ago", "3h ago", "12d ago", or "Mar 4, 2026" for older reviews.
function timeAgo(stamp, nowMs) {
    let when = parseTime(stamp);
    if (!isFinite(when)) {
        return "";
    }
    let seconds = Math.max(0, Math.floor(((nowMs || Date.now()) - when) / 1000));
    if (seconds < 3600) {
        return Math.max(1, Math.floor(seconds / 60)) + "m ago";
    }
    if (seconds < 86400) {
        return Math.floor(seconds / 3600) + "h ago";
    }
    if (seconds < 86400 * 60) {
        return Math.floor(seconds / 86400) + "d ago";
    }
    let date = new Date(when);
    let months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    return months[date.getUTCMonth()] + " " + date.getUTCDate() + ", " + date.getUTCFullYear();
}

// Only https links are opened; anything else falls back to the dashboard.
function safeLink(url) {
    let text = String(url || "");
    return /^https:\/\/[^\s]+$/.test(text) ? text : DASHBOARD_URL;
}

function businessName(company) {
    let name = cleanText(company.name || "Business", 60);
    let nickname = cleanText(company.location_nickname || "", 40);
    if (nickname && name.toLowerCase().indexOf(nickname.toLowerCase()) === -1) {
        name += " (" + nickname + ")";
    }
    return name;
}

// Pick the businesses to show. An empty setting means all of them (up to
// MAX_BUSINESSES, combined); otherwise an exact ID or a name match.
function chooseBusinesses(companies, wanted) {
    let valid = companies.filter(c => c && c.uuid && UUID_PATTERN.test(String(c.uuid)));
    let query = cleanText(wanted).toLowerCase();
    if (!query) {
        return valid.slice(0, MAX_BUSINESSES);
    }
    let byId = valid.filter(c => String(c.uuid).toLowerCase() === query);
    if (byId.length) {
        return byId;
    }
    let exact = valid.filter(c => businessName(c).toLowerCase() === query
        || cleanText(c.name).toLowerCase() === query);
    if (exact.length) {
        return exact.slice(0, MAX_BUSINESSES);
    }
    return valid.filter(c => businessName(c).toLowerCase().indexOf(query) !== -1).slice(0, MAX_BUSINESSES);
}

// Turn an HTTP failure into a short message. fatal = stop the whole refresh.
function errorFor(status, body, retryAfter) {
    let detail = "";
    try {
        let data = JSON.parse(body || "");
        detail = cleanText((data && (data.detail || data.title || data.message)) || "", 120);
    } catch (e) {
        detail = "";
    }
    if (!status) {
        return { message: "Could not reach Grades.com. Check the connection.", fatal: true };
    }
    if (status === 401) {
        return { message: "The API key was not accepted.", fatal: true };
    }
    if (status === 403) {
        return { message: detail || "The API key is missing the companies:read or reviews:read scope.", fatal: false };
    }
    if (status === 404) {
        return { message: "Business not found.", fatal: false };
    }
    if (status === 429) {
        let wait = parseInt(retryAfter, 10);
        return {
            message: wait > 0 ? "Too many requests. Try again in " + wait + " seconds." : "Too many requests. Try again later.",
            fatal: true,
        };
    }
    if (status >= 300 && status < 400) {
        return { message: "Grades.com answered with a redirect (HTTP " + status + ").", fatal: true };
    }
    return { message: "Grades.com had a problem (HTTP " + status + ").", fatal: false };
}

function buildUrl(base, path, params) {
    let query = [];
    for (let name in params || {}) {
        query.push(encodeURIComponent(name) + "=" + encodeURIComponent(String(params[name])));
    }
    return base + path + (query.length ? "?" + query.join("&") : "");
}

function reviewItem(review, nowMs) {
    let rating = review.rating;
    let lead;
    if (rating !== null && rating !== undefined && rating !== "") {
        lead = starString(rating);
    } else if (review.recommendation === "positive") {
        lead = "Recommends";
    } else if (review.recommendation === "negative") {
        lead = "Does not recommend";
    } else {
        lead = "Review";
    }
    let text = review.text ? cleanText(review.text, 220) : cleanText(review.text_notice || "", 220);
    return {
        lead: lead,
        author: cleanText(review.author || "A customer", 40),
        site: cleanText(review.site_name || review.source_name || "", 30),
        when: timeAgo(review.published_at, nowMs),
        time: parseTime(review.published_at) || 0,
        text: text,
        needsReply: review.needs_reply === true,
        link: safeLink(review.external_url),
    };
}

// Combine the per-business results into what the desklet and applet show.
function combine(results, reviewCount, nowMs) {
    let loaded = results.filter(r => !r.error);
    let rated = loaded.filter(r => r.rating !== null && r.rating !== undefined && isFinite(Number(r.rating)) && r.total > 0);
    let weight = rated.reduce((sum, r) => sum + r.total, 0);
    let reviews = [];
    loaded.forEach(r => {
        r.reviews.forEach(review => reviews.push(reviewItem(review, nowMs)));
    });
    reviews.sort((a, b) => b.time - a.time);
    return {
        state: "ok",
        name: results.length === 1 ? businessName(results[0].company) : results.length + " businesses",
        rating: weight ? rated.reduce((sum, r) => sum + Number(r.rating) * r.total, 0) / weight : null,
        total: loaded.reduce((sum, r) => sum + r.total, 0),
        unanswered: loaded.reduce((sum, r) => sum + r.unanswered, 0),
        reviews: reviews.slice(0, reviewCount),
        errors: results.filter(r => r.error).map(r => businessName(r.company) + ": " + r.error),
        updated: nowMs || Date.now(),
    };
}

// Load everything for the desklet or applet.
//   transport.get(url, headers, done(status, bodyText, retryAfter)); status 0 = network failure
//   options: { apiKey, business, reviewCount, base, userAgent, now }
//   callback(summary): summary.state is "setup", "error", "empty" or "ok"
function fetchSummary(transport, options, callback) {
    let key = String(options.apiKey || "").trim();
    if (!key) {
        callback({ state: "setup", message: "Add your Grades.com API key in the settings." });
        return;
    }
    let base = options.base || API_BASE;
    let reviewCount = Math.max(0, Math.min(MAX_REVIEWS, Math.floor(Number(options.reviewCount) || 0)));
    let headers = {
        "Authorization": "Bearer " + key,
        "Accept": "application/json",
    };
    let finished = false;
    let finish = summary => {
        if (!finished) {
            finished = true;
            callback(summary);
        }
    };
    let getJson = (path, params, done) => {
        transport.get(buildUrl(base, path, params), headers, (status, body, retryAfter) => {
            if (finished) {
                return;
            }
            if (status >= 200 && status < 300) {
                let data;
                try {
                    data = JSON.parse(body);
                } catch (e) {
                    done({ message: "Grades.com sent an answer that could not be read.", fatal: false });
                    return;
                }
                done(null, data || {});
                return;
            }
            done(errorFor(status, body, retryAfter));
        });
    };

    getJson("/companies", { limit: 100 }, (error, page) => {
        if (error) {
            finish({ state: "error", message: error.message });
            return;
        }
        let companies = Array.isArray(page.data) ? page.data : [];
        if (!companies.length) {
            finish({ state: "empty", message: "No businesses on this API key yet." });
            return;
        }
        let chosen = chooseBusinesses(companies, options.business);
        if (!chosen.length) {
            finish({ state: "error", message: "No business matches \"" + cleanText(options.business, 60) + "\"." });
            return;
        }
        let results = chosen.map(company => ({
            company: company, error: null, rating: null, total: 0, unanswered: 0, reviews: [], pending: reviewCount > 0 ? 3 : 2,
        }));
        let open = results.length;
        let partDone = (result, error) => {
            if (error && error.fatal) {
                finish({ state: "error", message: error.message });
                return;
            }
            if (error && !result.error) {
                result.error = error.message;
            }
            result.pending -= 1;
            if (result.pending > 0) {
                return;
            }
            open -= 1;
            if (open > 0) {
                return;
            }
            if (results.every(r => r.error)) {
                finish({ state: "error", message: results[0].error });
                return;
            }
            finish(combine(results, reviewCount, options.now));
        };
        results.forEach(result => {
            let path = "/companies/" + encodeURIComponent(String(result.company.uuid));
            getJson(path + "/stats", null, (error, body) => {
                if (!error) {
                    let stats = (body && body.data) || {};
                    result.rating = stats.average_rating === undefined ? null : stats.average_rating;
                    result.total = Math.max(0, Math.floor(Number(stats.total) || 0));
                }
                partDone(result, error);
            });
            getJson(path + "/reviews", { needs_reply: "true", limit: 1, include_total_quantity: "true" }, (error, body) => {
                if (!error) {
                    result.unanswered = Math.max(0, Math.floor(Number((body.meta || {}).total) || 0));
                }
                partDone(result, error);
            });
            if (reviewCount > 0) {
                getJson(path + "/reviews", { limit: reviewCount }, (error, body) => {
                    if (!error) {
                        result.reviews = (Array.isArray(body.data) ? body.data : []).slice(0, reviewCount);
                    }
                    partDone(result, error);
                });
            }
        });
    });
}

// Panel label for the applet, for example "4.7 · 3 to reply".
function panelLabel(summary) {
    if (!summary || summary.state !== "ok") {
        return "Grades.com";
    }
    let label = formatRating(summary.rating);
    if (summary.unanswered > 0) {
        label += " \u00b7 " + formatCount(summary.unanswered) + " to reply";
    }
    return label;
}

// HTTP over libsoup, for Cinnamon only. Works with libsoup 2.4 (Cinnamon
// before 6.0) and libsoup 3. Requests are asynchronous; close() cancels them.
function soupTransport(userAgent) {
    const Soup = imports.gi.Soup;
    const GLib = imports.gi.GLib;
    const Gio = imports.gi.Gio;
    let session = new Soup.Session({ user_agent: userAgent, timeout: TIMEOUT_SECONDS });
    let cancellable = new Gio.Cancellable();
    let closed = false;

    let bytesToString = bytes => {
        let data = bytes ? bytes.get_data() : null;
        if (!data || !data.length) {
            return "";
        }
        if (typeof TextDecoder !== "undefined") {
            return new TextDecoder("utf-8").decode(data);
        }
        return imports.byteArray.toString(data);
    };

    return {
        get: function (url, headers, done) {
            let message = Soup.Message.new("GET", url);
            if (!message) {
                done(0, "", null);
                return;
            }
            message.set_flags(Soup.MessageFlags.NO_REDIRECT);
            for (let name in headers) {
                message.request_headers.append(name, headers[name]);
            }
            if (Soup.MAJOR_VERSION === 2) {
                session.queue_message(message, (s, reply) => {
                    if (closed) {
                        return;
                    }
                    let status = reply.status_code >= 100 ? reply.status_code : 0;
                    let body = reply.response_body && reply.response_body.data ? String(reply.response_body.data) : "";
                    done(status, body, reply.response_headers.get_one("Retry-After"));
                });
                return;
            }
            session.send_and_read_async(message, GLib.PRIORITY_DEFAULT, cancellable, (s, result) => {
                let bytes;
                try {
                    bytes = s.send_and_read_finish(result);
                } catch (e) {
                    if (!closed) {
                        done(0, "", null);
                    }
                    return;
                }
                if (closed) {
                    return;
                }
                done(message.get_status(), bytesToString(bytes), message.get_response_headers().get_one("Retry-After"));
            });
        },
        close: function () {
            closed = true;
            cancellable.cancel();
            session.abort();
        },
    };
}
