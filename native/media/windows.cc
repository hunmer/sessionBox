#include <windows.h>
#include <shlwapi.h>
#include <shcore.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Media.h>
#include <winrt/Windows.Storage.Streams.h>
#include <systemmediatransportcontrolsinterop.h>
#include "bridge.h"

using namespace winrt;
using namespace winrt::Windows::Media;
using namespace winrt::Windows::Storage::Streams;
static SystemMediaTransportControls controls{nullptr};
static event_token token{};

static void start(void* window) {
  auto interop = get_activation_factory<SystemMediaTransportControls, ISystemMediaTransportControlsInterop>();
  check_hresult(interop->GetForWindow(static_cast<HWND>(window), guid_of<SystemMediaTransportControls>(), put_abi(controls)));
  controls.IsPlayEnabled(true);
  controls.IsPauseEnabled(true);
  token = controls.ButtonPressed([](auto const&, auto const& event) {
    switch (event.Button()) {
      case SystemMediaTransportControlsButton::Play: command("play"); break;
      case SystemMediaTransportControlsButton::Pause: command("pause"); break;
      default: break;
    }
  });
  controls.IsEnabled(true);
}
static void publish(const std::string& title, const std::string& artist, bool paused, void* bytes, size_t size) {
  auto display = controls.DisplayUpdater();
  display.ClearAll();
  display.Type(MediaPlaybackType::Music);
  display.MusicProperties().Title(to_hstring(title));
  display.MusicProperties().Artist(to_hstring(artist));
  if (size) {
    com_ptr<IStream> stream;
    stream.attach(SHCreateMemStream(static_cast<const BYTE*>(bytes), static_cast<UINT>(size)));
    IRandomAccessStream image{nullptr};
    if (stream && SUCCEEDED(CreateRandomAccessStreamOverStream(stream.get(), BSOS_DEFAULT,
        guid_of<IRandomAccessStream>(), put_abi(image)))) {
      display.Thumbnail(RandomAccessStreamReference::CreateFromStream(image));
    }
  }
  display.Update();
  controls.PlaybackStatus(paused ? MediaPlaybackStatus::Paused : MediaPlaybackStatus::Playing);
}
static void stop() {
  if (!controls) return;
  try {
    controls.ButtonPressed(token);
    controls.PlaybackStatus(MediaPlaybackStatus::Closed);
    controls.DisplayUpdater().ClearAll();
    controls.DisplayUpdater().Update();
    controls.IsEnabled(false);
  } catch (...) { /* Window already destroyed. */ }
  controls = nullptr;
}
