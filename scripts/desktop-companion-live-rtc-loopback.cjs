"use strict";
// ./node_modules/.bin/electron scripts/desktop-companion-live-rtc-loopback.cjs
// Two local Chromium peers and synthetic audio + pictures. No account, devices or OpenAI traffic.
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { setTimeout: wait } = require("node:timers/promises");
const { app, BrowserWindow } = require("electron");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "sg-rtc-loopback-"));
app.setPath("userData", root);
app.setPath("sessionData", root);
app.setName("Shoggoth Live RTC loopback");
app.on("window-all-closed", () => {});

async function remotePeer() {
  const peer = new RTCPeerConnection(),
    audio = new AudioContext(),
    outbound = audio.createMediaStreamDestination();
  const wave = audio.createOscillator(),
    gain = audio.createGain();
  gain.gain.value = 0.2;
  wave.connect(gain).connect(outbound);
  wave.start();
  await audio.resume();
  const state = { input: false, control: false };
  peer.ontrack = ({ track }) => {
    const source = new MediaStream([track]);
    const element = document.createElement(track.kind);
    document.body.append(element);
    element.srcObject = source;
    element.muted = true;
    element.play();
    if (track.kind === "video") {
      const context = document.createElement("canvas").getContext("2d");
      setInterval(() => {
        if (element.readyState < 2) return;
        context.drawImage(element, 0, 0);
        const [r, , b] = context.getImageData(12, 12, 1, 1).data;
        if (r > 175) state.red = true;
        if (b > 175) state.blue = true;
      }, 25);
    } else {
      const analyser = audio.createAnalyser();
      audio.createMediaStreamSource(source).connect(analyser);
      const data = new Float32Array(analyser.fftSize);
      setInterval(() => {
        analyser.getFloatTimeDomainData(data);
        if (data.some((v) => Math.abs(v) > 0.04)) state.input = true;
      }, 25);
    }
  };
  peer.ondatachannel = ({ channel }) => {
    const send = (event) => channel.send(JSON.stringify(event));
    channel.onmessage = ({ data }) => {
      const event = JSON.parse(data);
      if (event.type === "session.close") {
        state.closed = true;
        send({ type: "session.closed" });
      } else if (event.type === "session.thinking.append") {
        state.control = true;
        send({ type: "session.output_transcript.delta", delta: "OK" });
      }
    };
    const start = () => send({ type: "session.started", session: { model: "gpt-live-1.2" } });
    if (channel.readyState === "open") start();
    else channel.onopen = start;
  };
  window.answer = async (sdp) => {
    await peer.setRemoteDescription({ type: "offer", sdp });
    peer.addTrack(outbound.stream.getAudioTracks()[0], outbound.stream);
    await peer.setLocalDescription(await peer.createAnswer());
    if (peer.iceGatheringState !== "complete")
      await new Promise((resolve) => {
        peer.onicegatheringstatechange = () => {
          if (peer.iceGatheringState === "complete") resolve();
        };
        setTimeout(resolve, 1500);
      });
    return peer.localDescription.sdp;
  };
  window.fixture = state;
  window.frames = async () =>
    [...(await peer.getStats()).values()].find(
      (s) => s.type === "inbound-rtp" && s.kind === "video",
    )?.framesDecoded;
  window.picture = (color) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 320;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 320, 320);
    return canvas.toDataURL("image/jpeg").split(",")[1];
  };
  return Array.from(
    new Set(RTCRtpSender.getCapabilities("video").codecs.map((item) => item.mimeType)),
  );
}

async function run() {
  const remote = new BrowserWindow({
    show: false,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      autoplayPolicy: "no-user-gesture-required",
    },
  });
  const js = (expression) => remote.webContents.executeJavaScript(expression);
  remote.webContents.setAudioMuted(true);
  await remote.loadURL("data:text/html,<body></body>");
  console.log("Local WebRTC video codecs", await js("(" + remotePeer + ")()"));
  const original = global.fetch;
  let failure,
    opened,
    caption,
    heard = 0,
    count = 0,
    stats;
  global.fetch = async (url, options) => {
    try {
      assert.equal(url, "https://api.openai.com/v1/live/sessions");
      assert.equal(options.redirect, "error");
      assert.equal(options.method, "POST");
      const { transport, session } = JSON.parse(options.body);
      assert.equal(transport.type, "webrtc");
      assert.equal(session.model, "gpt-live-1.2");
      assert.equal(session.audio.output.voice, "marin");
      assert.equal(session.audio.format, undefined);
      assert.equal(session.delegation.type, "client");
      assert.ok(transport.sdp.includes("m=video") && transport.sdp.includes("H264/90000"));
      const sdp = await js("answer(" + JSON.stringify(transport.sdp) + ")");
      return Response.json(
        { session: { id: "local" }, transport: { type: "webrtc", sdp } },
        { status: 201 },
      );
    } catch (error) {
      failure = error;
      throw error;
    }
  };
  const { createLiveRTC } = require("../app/desktop-companion-live-rtc");
  const socket = createLiveRTC({ apiKey: "dummy-key-fixture" });
  const send = (message) => socket.send(JSON.stringify(message));
  socket.on("error", (error) => {
    failure ??= error;
  });
  socket.on("video-sent", () => count++);
  socket.on("video-stats", (values) => {
    stats = values;
  });
  socket.on("message", (raw) => {
    const event = JSON.parse(raw);
    if (event.type === "session.started") opened = true;
    if (event.type === "session.output_transcript.delta") caption = event.delta;
    if (event.type === "session.output_audio.delta") {
      const audio = Buffer.from(event.delta, "base64");
      for (let i = 0; i < audio.length; i += 2) if (Math.abs(audio.readInt16LE(i)) > 1000) heard++;
    }
  });
  const until = async (predicate, label) => {
    for (let i = 0; i < 175; i++) {
      if (failure) throw failure;
      if (await predicate()) return;
      await wait(50);
    }
    throw Error(
      "timeout " +
        label +
        " " +
        JSON.stringify({ remote: await js("fixture"), count, heard, caption }),
    );
  };
  const open = (target) =>
    target.on("open", () =>
      target.send(
        JSON.stringify({
          type: "session.start",
          session: {
            model: "gpt-live-1.2",
            instructions: "Local test.",
            audio: { format: { rate: 24000, type: "audio/pcm" }, output: { voice: "marin" } },
            delegation: { type: "client" },
            store: false,
          },
        }),
      ),
    );
  try {
    open(socket);
    await until(() => opened, "started");
    assert.equal(socket.readyState, 1);
    send({ type: "session.thinking.append", content: "Synthetic fixture", delegation_id: null });
    send({ type: "local.video", data: await js("picture('red')") });
    for (let i = 0; i < 24; i++) {
      const bytes = Buffer.alloc(1920);
      for (let j = 0; j < 960; j++)
        bytes.writeInt16LE(Math.round(14000 * Math.sin((2 * Math.PI * j) / 48)), j * 2);
      send({ type: "session.input_audio.append", audio: bytes.toString("base64") });
      await wait(40);
    }
    await until(
      async () => heard > 2000 && caption === "OK" && (await js("fixture.red && fixture.input")),
      "audio and red",
    );
    await until(() => stats?.framesEncoded > 1 && stats?.bytesSent > 0, "repeated red");
    const red = stats;
    assert.deepEqual(Object.keys(red).sort(), ["bytesSent", "framesEncoded"]);
    send({ type: "local.video", data: await js("picture('blue')") });
    await until(async () => count >= 2 && (await js("fixture.blue")), "blue");
    await until(
      () => stats.framesEncoded > red.framesEncoded && stats.bytesSent > red.bytesSent,
      "encoded blue",
    );
    await wait(4700);
    const decoded = await js("frames()");
    assert.ok(decoded > 1);
    await wait(900);
    assert.equal(await js("frames()"), decoded, "video stops if no checked frame renews the lease");
    await js("fixture.red = false");
    send({ type: "local.video", data: await js("picture('red')") });
    await until(async () => count >= 3 && (await js("fixture.red")), "renewed camera track");
    socket.pauseVideo();
    await wait(400);
    const paused = await js("frames()");
    await wait(850);
    assert.equal(await js("frames()"), paused, "delegation pauses video before the lease expires");
    assert.equal(socket.readyState, 1, "pausing video keeps audio connected");
    const audioBeforeClose = heard;
    socket.close();
    assert.equal(socket.readyState, 3);
    send({ type: "local.video", data: await js("picture('blue')") });
    await until(
      () => socket.readyState === 3 && BrowserWindow.getAllWindows().length === 1,
      "cleanup",
    );
    assert.equal(heard, audioBeforeClose);
    assert.equal(count, 3);
    assert.equal(await js("fixture.closed"), true);
    console.log(
      "PASS Live WebRTC loopback: H264, red -> blue, remote and outgoing audio, data channel, expiry, resume, pause, cleanup",
    );
    const reply = Promise.withResolvers();
    let signal, status;
    global.fetch = (_url, options) => {
      signal = options.signal;
      return reply.promise;
    };
    const aborted = createLiveRTC({ apiKey: "dummy-key-fixture" });
    aborted.on("message", () => {
      failure = Error("stale handshake");
    });
    open(aborted);
    await until(() => signal, "aborted exchange");
    aborted.close();
    assert.equal(signal.aborted, true);
    assert.equal(BrowserWindow.getAllWindows().length, 1);
    reply.resolve(Response.json({ transport: { type: "webrtc", sdp: "late" } }));
    global.fetch = async () => new Response("must remain private", { status: 401 });
    const denied = createLiveRTC({ apiKey: "dummy-key-fixture" });
    denied.on("unexpected-response", (_, response) => {
      status = response.statusCode;
      assert.deepEqual(Object.keys(response).sort(), ["resume", "statusCode"]);
    });
    open(denied);
    await until(() => denied.readyState === 3, "denied session");
    assert.equal(status, 401);
    assert.equal(BrowserWindow.getAllWindows().length, 1);
    console.log(
      "PASS Live WebRTC cancellation fences late SDP, 401 is reported without raw errors",
    );
  } finally {
    global.fetch = original;
    socket.terminate();
    remote.destroy();
  }
}
app
  .whenReady()
  .then(run)
  .then(
    () => 0,
    (error) => {
      console.error(error);
      return 1;
    },
  )
  .then((code) => {
    fs.rmSync(root, { recursive: true, force: true });
    app.exit(code);
  });
