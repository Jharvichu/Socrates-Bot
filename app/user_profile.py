from copy import deepcopy

from sqlalchemy.orm import Session

from app.languages import DEFAULT_LANGUAGE, is_valid_language
from app.models import Attempt, Exercise, User
from app.pet_manager import VirtualPet

# Motor de personalizacion continua del estudiante.
# El perfil vive en la columna users.profile_json y cada intento queda ademas en la tabla attempts.

DEFAULT_PROFILE = {
    "profile_type": "estandar",
    "language": DEFAULT_LANGUAGE,
    "accessibility": {
        "screen_reader_optimized": False,
        "hands_free_voice": True,
        "high_contrast": False,
        "tts_speed": 1.0,
        "font_scale": 1.0,
        "tts_volume": 1.0,
        "tts_pitch": 1.0,
        "tts_voice": "",
        "auto_read_hints": True,
        "earcons": True,
        "recognition_lang": "",
        "reduce_motion": False,
        "text_spacing": False,
        "editor_font_size": 15,
    },
    "progress": {
        "points": 0,
        "exercises_solved": [],
        "consecutive_errors": 0,
        "total_attempts": 0,
        "errors_by_topic": {},
    },
    "affective_state": {
        "inferred_emotion": "curioso",
        "frustration_level": 0,
        "motivation_level": 80,
    },
    "pet_stage": "huevo",
}


def _merge_defaults(profile: dict) -> dict:
    # Completa campos faltantes de perfiles guardados con versiones anteriores
    merged = deepcopy(DEFAULT_PROFILE)
    for key, value in (profile or {}).items():
        if isinstance(value, dict) and isinstance(merged.get(key), dict):
            merged[key].update(value)
        else:
            merged[key] = value
    return merged


class UserProfileManager:
    def __init__(self, db: Session):
        self.db = db

    def load_profile(self, user: User) -> dict:
        profile = _merge_defaults(user.profile)
        profile["user_id"] = str(user.id)
        profile["display_name"] = user.name
        profile["role"] = user.role
        return profile

    def save_profile(self, user: User, profile: dict):
        # Los campos de identidad viven en la tabla de usuarios, no en el JSON
        stored = {k: v for k, v in profile.items() if k not in ("user_id", "display_name", "role")}
        user.profile = stored
        self.db.add(user)
        self.db.commit()

    def record_attempt(
        self,
        user: User,
        exercise: Exercise,
        passed: bool,
        tests_passed: int = 0,
        tests_total: int = 0,
        error_type: str = "",
        code: str = "",
    ) -> dict:
        profile = self.load_profile(user)
        prog = profile["progress"]
        aff = profile["affective_state"]
        prog["total_attempts"] += 1

        points_awarded = 0
        first_solve = False
        if passed:
            if exercise.id not in prog["exercises_solved"]:
                prog["exercises_solved"].append(exercise.id)
                points_awarded = int(exercise.points)
                prog["points"] += points_awarded
                first_solve = True
            prog["consecutive_errors"] = 0
            aff["frustration_level"] = max(0, aff["frustration_level"] - 20)
            aff["motivation_level"] = min(100, aff["motivation_level"] + 15)
            aff["inferred_emotion"] = "entusiasmado"
        else:
            prog["consecutive_errors"] += 1
            topics = prog["errors_by_topic"]
            topics[exercise.topic] = topics.get(exercise.topic, 0) + 1
            aff["frustration_level"] = min(100, aff["frustration_level"] + 25)
            aff["motivation_level"] = max(20, aff["motivation_level"] - 10)
            aff["inferred_emotion"] = "frustrado" if prog["consecutive_errors"] >= 3 else "reflexivo"

        # Sincronizacion con la mascota
        pet = VirtualPet(current_stage=profile.get("pet_stage", "huevo"))
        pet_update = pet.update_after_exercise(passed, prog["consecutive_errors"], prog["points"])
        profile["pet_stage"] = pet_update["stage_key"]

        self.db.add(
            Attempt(
                user_id=user.id,
                exercise_id=exercise.id,
                language=exercise.language,
                passed=passed,
                tests_passed=tests_passed,
                tests_total=tests_total,
                error_type=(error_type or "")[:60],
                code=(code or "")[:20000],
            )
        )
        self.save_profile(user, profile)
        return {
            "profile": profile,
            "pet_state": pet_update,
            "points_awarded": points_awarded,
            "first_solve": first_solve,
        }

    def update_accessibility(self, user: User, profile_type: str, settings: dict) -> dict:
        profile = self.load_profile(user)
        profile["profile_type"] = profile_type
        for key, value in settings.items():
            if key in profile["accessibility"]:
                profile["accessibility"][key] = value
        self.save_profile(user, profile)
        return profile

    def set_language(self, user: User, language: str) -> dict:
        profile = self.load_profile(user)
        if is_valid_language(language):
            profile["language"] = language
            self.save_profile(user, profile)
        return profile
