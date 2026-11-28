from django.contrib import admin
from django.urls import include, path

from .views import health

urlpatterns = [
    path("admin/", admin.site.urls),
    path("api/health/", health, name="health"),
    path("api/v1/", include("api.urls")),  # SimpMusic-style YouTube Music pipeline (research)
    path("api/", include("accounts.urls")),
    path("api/", include("music.urls")),
    path("api/", include("library.urls")),
    path("api/", include("social.urls")),
]
