#pragma once
#include <node_api.h>
#include <string>
#include <mutex>

// MediaPlayer 和 SMTC 可能从系统线程调用。只把固定命令送回主线程。
static std::mutex guard;
static napi_threadsafe_function sink = nullptr;
static void command(const char* action) {
  std::lock_guard<std::mutex> lock(guard);
  if (sink) napi_call_threadsafe_function(sink, const_cast<char*>(action), napi_tsfn_nonblocking);
}
static void detach() {
  std::lock_guard<std::mutex> lock(guard);
  if (sink) napi_release_threadsafe_function(sink, napi_tsfn_abort);
  sink = nullptr;
}
static void deliver(napi_env env, napi_value callback, void*, void* data) {
  if (!env || !callback) return;
  napi_value arg, self;
  napi_create_string_utf8(env, static_cast<char*>(data), NAPI_AUTO_LENGTH, &arg);
  napi_get_undefined(env, &self);
  napi_call_function(env, self, callback, 1, &arg, nullptr);
}
static std::string text(napi_env env, napi_value value) {
  size_t size = 0;
  napi_get_value_string_utf8(env, value, nullptr, 0, &size);
  std::string s(size + 1, 0);
  napi_get_value_string_utf8(env, value, &s[0], size + 1, &size);
  s.resize(size);
  return s;
}
static void start(void* window);
static void stop();
static void publish(const std::string& title, const std::string& artist, bool paused, void* bytes, size_t size);
static void cleanup(void*) { detach(); stop(); }
static napi_value update(napi_env env, napi_callback_info info) {
  napi_value args[6];
  size_t count = 6;
  napi_get_cb_info(env, info, &count, args, nullptr, nullptr);
  if (!count) { cleanup(nullptr); return nullptr; }
  if (count != 6) return nullptr;
  void *handle = nullptr, *art = nullptr;
  size_t length = 0, size = 0;
  bool paused = true;
  napi_get_buffer_info(env, args[0], &handle, &length);
  napi_get_value_bool(env, args[4], &paused);
  napi_get_buffer_info(env, args[5], &art, &size);
  if (length < sizeof(void*)) return nullptr;
  try {
    if (!sink) {
      napi_value name;
      napi_create_string_utf8(env, "SessionBox media", NAPI_AUTO_LENGTH, &name);
      if (napi_create_threadsafe_function(env, args[1], nullptr, name, 0, 1, nullptr, nullptr, nullptr, deliver, &sink) != napi_ok)
        return napi_throw_error(env, nullptr, "Media callback unavailable"), nullptr;
      napi_unref_threadsafe_function(env, sink);
      start(*static_cast<void**>(handle));
    }
    publish(text(env, args[2]), text(env, args[3]), paused, art, size);
  } catch (...) {
    cleanup(nullptr);
    napi_throw_error(env, nullptr, "System media controls unavailable");
  }
  return nullptr;
}
NAPI_MODULE_INIT() {
  napi_add_env_cleanup_hook(env, cleanup, nullptr);
  napi_value fn;
  napi_create_function(env, "update", NAPI_AUTO_LENGTH, update, nullptr, &fn);
  return fn;
}
