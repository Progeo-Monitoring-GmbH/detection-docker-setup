from rest_framework.routers import DefaultRouter

# What a detail route takes as its <pk>: a database id.
ID_PATTERN = "[0-9]+"


class CustomRouter(DefaultRouter):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        # DRF's default ("[^/.]+") hands any text to the view as pk:
        # /v1/location/NaN/heatmap/ (a frontend that had no id yet) ended in
        # filter(pk="NaN") -> ValueError -> 500. With digits only such a URL
        # matches no route: a 404 before any view runs. A viewset whose lookup
        # is not a number names its own lookup_value_regex (as ScreenReviewViewSet).
        # Pinned by tests/test_router_regressions.py, should DRF rename the attribute.
        self._default_value_pattern = ID_PATTERN

    @staticmethod
    def get_default_base_name(viewset):
        # Override the default base name to include 'account'
        return f'{viewset.__name__.lower()}-account'
