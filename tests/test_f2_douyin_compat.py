import asyncio
import sys
import types
import unittest
from contextlib import asynccontextmanager
from unittest.mock import patch

from workers import platform_job


class _FakeResponse:
    def __init__(self, status_code=200, headers=None, exc=None):
        self.status_code = status_code
        self.headers = headers or {}
        self._exc = exc

    def raise_for_status(self):
        if self._exc is not None:
            raise self._exc


class F2DouyinCompatTests(unittest.TestCase):
    def _build_fake_f2(self):
        f2_mod = types.ModuleType("f2")
        f2_utils = types.ModuleType("f2.utils")
        f2_http = types.ModuleType("f2.utils.http")
        http_utils = types.ModuleType("f2.utils.http.utils")
        f2_dl = types.ModuleType("f2.dl")
        base_dl = types.ModuleType("f2.dl.base_downloader")
        f2_apps = types.ModuleType("f2.apps")
        f2_douyin = types.ModuleType("f2.apps.douyin")
        dy_filter = types.ModuleType("f2.apps.douyin.filter")

        async def orig_get_content_length(*args, **kwargs):
            return 0

        http_utils.get_content_length = orig_get_content_length
        http_utils._hint_cdn_denied = lambda exc: None
        base_dl.get_content_length = orig_get_content_length

        class _BaseFilter:
            def __init__(self, data):
                self._data = data

            def _get_list_attr_value(self, expr):
                if expr == "$.aweme_list[*].images":
                    return [a.get("images") for a in self._data.get("aweme_list", [])]
                if expr == "$.data[*].aweme.images":
                    return [
                        d.get("aweme", {}).get("images")
                        for d in self._data.get("data", [])
                    ]
                if expr == "$.aweme_list[*].item.images":
                    return [
                        a.get("item", {}).get("images")
                        for a in self._data.get("aweme_list", [])
                    ]
                return []

        class UserPostFilter(_BaseFilter):
            @property
            def images_video(self):
                return []

        class FriendFeedFilter(_BaseFilter):
            @property
            def images_video(self):
                return []

        class HomePostSearchFilter(_BaseFilter):
            @property
            def images_video(self):
                return []

        class PostDetailFilter(_BaseFilter):
            @property
            def images_video(self):
                return []

        dy_filter.UserPostFilter = UserPostFilter
        dy_filter.FriendFeedFilter = FriendFeedFilter
        dy_filter.HomePostSearchFilter = HomePostSearchFilter
        dy_filter.PostDetailFilter = PostDetailFilter

        modules = {
            "f2": f2_mod,
            "f2.utils": f2_utils,
            "f2.utils.http": f2_http,
            "f2.utils.http.utils": http_utils,
            "f2.dl": f2_dl,
            "f2.dl.base_downloader": base_dl,
            "f2.apps": f2_apps,
            "f2.apps.douyin": f2_douyin,
            "f2.apps.douyin.filter": dy_filter,
        }
        return modules, http_utils, base_dl, dy_filter

    def test_live_video_url_candidates_edge_cases(self):
        self.assertEqual(platform_job._live_video_url_candidates(None), [])
        self.assertEqual(platform_job._live_video_url_candidates({"video": None}), [])
        self.assertEqual(
            platform_job._live_video_url_candidates(
                {
                    "video": {
                        "play_addr": {
                            "url_list": [
                                "https://v26.example/a.mp4",
                                "",
                                "https://v11.example/b.mp4",
                                "https://v26.example/a.mp4",
                                None,
                            ]
                        }
                    }
                }
            ),
            ["https://v26.example/a.mp4", "https://v11.example/b.mp4"],
        )

    def test_get_content_length_passes_headers_and_is_idempotent(self):
        modules, http_utils, base_dl, _ = self._build_fake_f2()
        seen_headers = []
        seen_calls = []

        class FakeAsyncClient:
            def __init__(self, **kwargs):
                seen_headers.append(kwargs.get("headers"))

            async def __aenter__(self):
                return self

            async def __aexit__(self, *args):
                return False

            async def head(self, url):
                seen_calls.append(("HEAD", url))
                if "fallback" in url:
                    return _FakeResponse(
                        403,
                        exc=fake_httpx.HTTPStatusError(
                            "403", request=None, response=_FakeResponse(403)
                        ),
                    )
                return _FakeResponse(200, {"Content-Length": "181078"})

            @asynccontextmanager
            async def stream(self, method, url):
                seen_calls.append((method, url))
                yield _FakeResponse(200, {"Content-Length": "654321"})

        fake_httpx = types.SimpleNamespace(
            AsyncClient=FakeAsyncClient,
            AsyncHTTPTransport=lambda **kw: kw,
            Timeout=lambda **kw: kw,
            Limits=lambda **kw: kw,
            TimeoutException=TimeoutError,
            ConnectTimeout=TimeoutError,
            ReadTimeout=TimeoutError,
            HTTPStatusError=type(
                "HTTPStatusError",
                (Exception,),
                {
                    "__init__": lambda self, msg, request=None, response=None: (
                        Exception.__init__(self, msg),
                        setattr(self, "response", response),
                    )[0]
                },
            ),
        )
        modules["httpx"] = fake_httpx

        with patch.dict(sys.modules, modules):
            platform_job._install_f2_douyin_compat()
            patched = http_utils.get_content_length
            self.assertIs(base_dl.get_content_length, patched)
            platform_job._install_f2_douyin_compat()
            self.assertIs(http_utils.get_content_length, patched)

            length = asyncio.run(
                patched(
                    "https://v26-web.douyinvod.com/clip.mp4",
                    headers={
                        "Referer": "https://www.douyin.com/",
                        "User-Agent": "TestUA/1.0",
                        "Cookie": "sid=demo",
                        "X-Empty": None,
                    },
                )
            )
            self.assertEqual(length, 181078)
            self.assertEqual(seen_headers[-1]["Referer"], "https://www.douyin.com/")
            self.assertEqual(seen_headers[-1]["User-Agent"], "TestUA/1.0")
            self.assertEqual(seen_headers[-1]["Cookie"], "sid=demo")
            self.assertNotIn("X-Empty", seen_headers[-1])

            fallback_len = asyncio.run(
                patched(
                    "https://v26-web.douyinvod.com/fallback.mp4",
                    headers={"Referer": "https://www.douyin.com/"},
                )
            )
            self.assertEqual(fallback_len, 654321)
            self.assertIn(
                ("GET", "https://v26-web.douyinvod.com/fallback.mp4"), seen_calls
            )

    def test_images_video_filters_keep_all_candidate_urls(self):
        modules, _, _, dy_filter = self._build_fake_f2()
        sample_images = [
            {
                "video": {
                    "play_addr": {
                        "url_list": [
                            "https://v26-web.douyinvod.com/1.mp4",
                            "https://v11-weba.douyinvod.com/1.mp4",
                            "https://www.douyin.com/aweme/v1/play/?id=1",
                        ]
                    }
                }
            },
            {"url_list": ["https://static.example/pic.webp"]},
            {
                "video": {
                    "play_addr": {
                        "url_list": [
                            "https://v26-web.douyinvod.com/2.mp4",
                            "https://v26-web.douyinvod.com/2.mp4",
                        ]
                    }
                }
            },
        ]
        expected = [
            [
                "https://v26-web.douyinvod.com/1.mp4",
                "https://v11-weba.douyinvod.com/1.mp4",
                "https://www.douyin.com/aweme/v1/play/?id=1",
            ],
            ["https://v26-web.douyinvod.com/2.mp4"],
        ]

        with patch.dict(sys.modules, modules):
            platform_job._install_f2_douyin_compat()
            first_getter = dy_filter.UserPostFilter.images_video.fget
            platform_job._install_f2_douyin_compat()
            self.assertIs(dy_filter.UserPostFilter.images_video.fget, first_getter)

            self.assertEqual(
                dy_filter.UserPostFilter(
                    {"aweme_list": [{"images": sample_images}, {"images": None}]}
                ).images_video,
                [expected, []],
            )
            self.assertEqual(
                dy_filter.FriendFeedFilter(
                    {"data": [{"aweme": {"images": sample_images}}, {"aweme": {}}]}
                ).images_video,
                [expected, None],
            )
            self.assertEqual(
                dy_filter.HomePostSearchFilter(
                    {"aweme_list": [{"item": {"images": sample_images}}, {"item": {}}]}
                ).images_video,
                [expected, None],
            )
            self.assertEqual(
                dy_filter.PostDetailFilter(
                    {"aweme_detail": {"images": sample_images}}
                ).images_video,
                expected,
            )


if __name__ == "__main__":
    unittest.main()
