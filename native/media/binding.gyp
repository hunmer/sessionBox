{
  "targets": [{
    "target_name": "media",
    "conditions": [
      ["OS=='mac'", {
        "sources": ["mac.mm"],
        "xcode_settings": {
          "CLANG_ENABLE_OBJC_ARC": "YES",
          "GCC_ENABLE_CPP_EXCEPTIONS": "YES",
          "MACOSX_DEPLOYMENT_TARGET": "12.0",
          "OTHER_LDFLAGS": ["-framework", "MediaPlayer", "-framework", "AppKit"]
        }
      }],
      ["OS=='win'", {
        "sources": ["windows.cc"],
        "libraries": ["windowsapp.lib", "shcore.lib", "shlwapi.lib"],
        "msvs_settings": { "VCCLCompilerTool": { "ExceptionHandling": 1, "AdditionalOptions": ["/std:c++20", "/await:strict"] } }
      }]
    ]
  }]
}
